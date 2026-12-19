import crypto from 'crypto';
import Order from '../models/orderModel.js';
import User from '../models/userModel.js';
import Product from '../models/productModel.js';
import nodemailer from 'nodemailer';
import { getRazorpayInstance, getRazorpayKeyId } from '../config/razorpay.js';

const DELIVERY_FEE = Number(process.env.DELIVERY_FEE || 50);
const PAYMENT_RESERVATION_TTL_MS = Number(process.env.PAYMENT_RESERVATION_TTL_MS || 15 * 60 * 1000);

const normalizeText = (value) => String(value || "").trim().toLowerCase();

const normalizePincode = (value) => String(value || "").replace(/\D/g, "").trim();

const validateShippingDetails = async (shippingDetails) => {
    if (!shippingDetails) return 'Shipping details are required';

    const { fullName, email, phone, address, city, state, country, zip } = shippingDetails;

    if (!fullName || !email || !phone || !address || !city || !state || !country || !zip) {
        return 'All shipping details are required';
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return 'Invalid email address';
    }

    if (!/^\d{10}$/.test(String(phone).replace(/\D/g, ''))) {
        return 'Phone number must be 10 digits';
    }

    const normalizedZip = normalizePincode(zip);
    if (!/^\d{5,6}$/.test(normalizedZip)) {
        return 'ZIP Code must be 5-6 digits';
    }
    return null;
};

const buildSecureOrder = async (items) => {
    if (!items || !Array.isArray(items) || items.length === 0) {
        throw new Error('Items are required');
    }

    const secureItems = [];
    let computedTotal = 0;

    for (const item of items) {
        const productId = item.productId;
        const quantity = Number(item.quantity || 0);
        const size = item.size || '';

        if (!productId || quantity <= 0) {
            throw new Error('Invalid item in order');
        }

        const product = await Product.findById(productId).select('name price stock images category isActive');
        if (!product) {
            throw new Error(`Product not found: ${productId}`);
        }

        if (product.isActive === false) {
            throw new Error(`Product is inactive: ${product.name}`);
        }

        if (product.stock < quantity) {
            throw new Error(`Insufficient stock for ${product.name}`);
        }

        const safePrice = Number(product.price);
        const lineTotal = safePrice * quantity;

        secureItems.push({
            productId: product._id,
            name: product.name,
            price: safePrice,
            quantity,
            size,
            image: Array.isArray(product.images) ? product.images[0] : product.images,
            category: product.category,
        });

        computedTotal += lineTotal;
    }

    const totalAmount = computedTotal + DELIVERY_FEE;

    return { secureItems, totalAmount };
};

const adjustProductStock = async (items, direction) => {
    const delta = Number(direction || 0);
    if (!delta || !Array.isArray(items) || items.length === 0) {
        return;
    }

    for (const item of items) {
        await Product.updateOne(
            { _id: item.productId },
            { $inc: { stock: delta * Number(item.quantity || 0) } }
        );
    }
};

const reserveProductStock = async (items) => {
    const reserved = [];
    try {
        for (const item of items) {
            const quantity = Number(item.quantity || 0);
            const result = await Product.updateOne(
                { _id: item.productId, stock: { $gte: quantity } },
                { $inc: { stock: -quantity } }
            );
            if (result.modifiedCount !== 1) {
                throw new Error(`Insufficient stock for ${item.name || item.productId}`);
            }
            reserved.push({ productId: item.productId, quantity });
        }
        return reserved;
    } catch (error) {
        if (reserved.length) await adjustProductStock(reserved, 1);
        throw error;
    }
};

const releaseReservation = async (order, reason = 'Payment reservation released', expired = false) => {
    const claimed = await Order.findOneAndUpdate(
        { _id: order?._id, 'reservation.status': 'Active' },
        {
            $set: {
                'reservation.status': expired ? 'Expired' : 'Released',
                'reservation.releasedAt': new Date(),
                'reservation.releaseReason': reason,
            }
        },
        { new: true }
    );
    if (claimed) {
        await adjustProductStock(claimed.reservation.items, 1);
        if (order) order.reservation = claimed.reservation;
    }
    return Boolean(claimed);
};

const commitReservation = async (order) => {
    const committed = await Order.findOneAndUpdate(
        { _id: order?._id, 'reservation.status': 'Active', 'reservation.expiresAt': { $gt: new Date() } },
        { $set: { 'reservation.status': 'Committed', 'reservation.committedAt': new Date() } },
        { new: true }
    );
    if (committed && order) order.reservation = committed.reservation;
    return Boolean(committed);
};

export const cleanupExpiredReservations = async () => {
    const expiredOrders = await Order.find({
        'reservation.status': 'Active',
        'reservation.expiresAt': { $lte: new Date() },
    }).select('_id reservation');
    for (const order of expiredOrders) {
        try { await releaseReservation(order, 'Payment reservation expired', true); }
        catch (error) { console.error('Reservation cleanup error:', error); }
    }
};

const reservationCleanupTimer = setInterval(cleanupExpiredReservations, 15 * 60 * 1000);
reservationCleanupTimer.unref?.();

const sanitizeOrderText = (value, max = 500) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);

const isOnlinePaidOrder = (order) => String(order?.paymentMethod || '').toLowerCase() === 'razorpay';

const processOnlineOrderRefund = async (order, adminNotes = '') => {
        if (!order?.razorpayPaymentId) {
                order.paymentStatus = 'Refund Failed';
                order.refund = {
                        ...(order.refund || {}),
                        status: 'Failed',
                        amount: Number(order.totalAmount || 0),
                        reason: 'Missing Razorpay payment reference',
                        failedAt: new Date(),
                        failureReason: 'Missing Razorpay payment reference',
                };
                order.cancelRequest = {
                        ...(order.cancelRequest || {}),
                        adminNotes: adminNotes || 'Refund failed: missing Razorpay payment reference',
                };
                return { ok: false, message: 'Missing Razorpay payment reference' };
        }

        try {
            const razorpay = getRazorpayInstance();
            const refundAmount = Math.round(Number(order.totalAmount || 0) * 100);
            const refundReason = String(
                order.returnRequest?.reason || order.cancelRequest?.reason || 'Order refund'
            );
            const refundSource = order.returnRequest?.status === 'Approved' ? 'Return' : 'Cancellation';

            order.refund = {
                ...(order.refund || {}),
                status: 'Initiated',
                amount: Number(order.totalAmount || 0),
                currency: 'INR',
                reason: refundReason,
                source: refundSource,
                initiatedAt: new Date(),
                failedAt: null,
                failureReason: '',
            };
            const refundResponse = await razorpay.payments.refund(order.razorpayPaymentId, {
                amount: refundAmount,
                notes: {
                    orderId: String(order._id),
                    reason: refundReason,
                },
            });

            order.paymentStatus = 'Refund Pending';
            order.refund.razorpayRefundId = String(refundResponse?.id || '');
            order.refund.currency = String(refundResponse?.currency || 'INR').toUpperCase();
            order.cancelRequest = {
                ...(order.cancelRequest || {}),
                adminNotes: adminNotes || order.cancelRequest?.adminNotes || '',
                decidedBy: order.cancelRequest?.decidedBy || '',
            };

            return { ok: true, refundId: String(refundResponse?.id || '') };
        } catch (error) {
            order.paymentStatus = 'Refund Failed';
            order.refund = {
                ...(order.refund || {}),
                status: 'Failed',
                amount: Number(order.totalAmount || 0),
                failedAt: new Date(),
                failureReason: error?.error?.description || error?.message || 'Refund failed',
            };
            return { ok: false, message: error?.error?.description || error?.message || 'Refund failed' };
        }
};

const verifyRazorpayWebhook = (rawBody, signature) => {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret || !rawBody || !signature) return false;

    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const expectedBuffer = Buffer.from(expected);
    const receivedBuffer = Buffer.from(String(signature));
    return expectedBuffer.length === receivedBuffer.length
        && crypto.timingSafeEqual(expectedBuffer, receivedBuffer);
};

export const handleRazorpayWebhook = async (req, res) => {
    if (!verifyRazorpayWebhook(req.rawBody, req.headers['x-razorpay-signature'])) {
        return res.status(401).json({ success: false, message: 'Invalid webhook signature' });
    }

    try {
        const event = String(req.body?.event || '');
        const entity = req.body?.payload?.refund?.entity || req.body?.payload?.payment?.entity;
        const paymentId = String(entity?.payment_id || entity?.id || '');
        const orderId = String(entity?.order_id || '');

        if (!paymentId && !orderId) {
            return res.status(400).json({ success: false, message: 'Webhook does not contain an order reference' });
        }

        const order = await Order.findOne({
            $or: [
                ...(paymentId ? [{ razorpayPaymentId: paymentId }] : []),
                ...(orderId ? [{ razorpayOrderId: orderId }] : []),
            ],
        });

        if (!order) {
            return res.status(404).json({ success: false, message: 'Order not found for webhook reference' });
        }

        const webhookDate = new Date();
        const paymentEntity = req.body?.payload?.payment?.entity;
        if (['payment.authorized', 'payment.captured'].includes(event)) {
            order.razorpayPaymentId = paymentId || order.razorpayPaymentId;
            order.paymentVerification = {
                ...(order.paymentVerification || {}),
                attemptedAt: webhookDate,
                lastEvent: event,
            };
            if (order.paymentStatus === 'Paid') {
                return res.status(200).json({ success: true, reconciled: true, duplicate: true });
            }
            if (order.reservation?.status === 'Active' && await commitReservation(order)) {
                order.paymentStatus = 'Paid';
                order.status = 'Processing';
                order.paidAt = order.paidAt || webhookDate;
                order.paymentVerification.status = 'Verified';
                await order.save();
                await User.findByIdAndUpdate(order.user, { cart: [] });
                return res.status(200).json({ success: true, reconciled: true });
            }
            order.paymentStatus = 'Failed';
            order.status = 'Cancelled';
            order.paymentVerification.status = 'PaymentReceivedAfterRelease';
            order.paymentVerification.failureReason = 'Payment received after stock reservation was released or expired';
            await order.save();
            return res.status(200).json({ success: true, reconciled: false, pendingReview: true });
        }
        if (event === 'payment.failed') {
            order.razorpayPaymentId = paymentId || order.razorpayPaymentId;
            order.paymentStatus = 'Failed';
            order.status = 'Cancelled';
            order.paymentVerification = {
                ...(order.paymentVerification || {}),
                status: 'Failed',
                attemptedAt: webhookDate,
                lastEvent: event,
                failureReason: String(paymentEntity?.error_description || 'Razorpay reported payment failure').slice(0, 500),
            };
            await releaseReservation(order, 'Razorpay reported payment failure');
            await order.save();
            return res.status(200).json({ success: true, reconciled: true });
        }

        const refundEntity = req.body?.payload?.refund?.entity;
        const refundId = String(refundEntity?.id || order.refund?.razorpayRefundId || '');
        order.refund = {
            ...(order.refund || {}),
            amount: refundEntity?.amount ? Number(refundEntity.amount) / 100 : Number(order.refund?.amount || order.totalAmount || 0),
            currency: String(refundEntity?.currency || order.refund?.currency || 'INR').toUpperCase(),
            razorpayRefundId: refundId,
            webhookUpdatedAt: webhookDate,
        };

        if (['refund.created', 'refund.pending'].includes(event)) {
            order.refund.status = 'Initiated';
            order.paymentStatus = 'Refund Pending';
        } else if (['refund.processed', 'payment.refunded'].includes(event)) {
            order.refund.status = 'Processed';
            order.refund.processedAt = webhookDate;
            order.paymentStatus = 'Refunded';
        } else if (event === 'refund.failed') {
            order.refund.status = 'Failed';
            order.refund.failedAt = webhookDate;
            order.refund.failureReason = String(refundEntity?.failure_reason || refundEntity?.error_description || 'Razorpay marked the refund as failed');
            order.paymentStatus = 'Refund Failed';
        } else {
            return res.status(200).json({ success: true, ignored: true });
        }

        await order.save();
        return res.status(200).json({ success: true });
    } catch (error) {
        console.error('Razorpay webhook error:', error);
        return res.status(500).json({ success: false, message: 'Failed to process webhook' });
    }
};

const createEmailTransporter = () =>
    process.env.EMAIL_HOST
        ? nodemailer.createTransport({
            host: process.env.EMAIL_HOST,
            port: Number(process.env.EMAIL_PORT) || 587,
            secure: process.env.EMAIL_SECURE === 'true',
            auth: {
                user: process.env.EMAIL_USER,
                pass: process.env.EMAIL_PASS,
            },
        })
        : nodemailer.createTransport({
            service: 'gmail',
            auth: {
                user: process.env.EMAIL_USER,
                pass: process.env.EMAIL_PASS,
            },
        });

const sendRequestDecisionEmail = async ({
    order,
    requestType,
    decision,
    adminNotes,
    previousStatus,
}) => {
    const recipientEmail = order?.shippingDetails?.email;
    if (!recipientEmail) return;

    const customerName = order?.shippingDetails?.fullName || 'Customer';
    const isApproved = decision === 'Approved';
    const currentStatus = order?.status;

    const transporter = createEmailTransporter();
    await transporter.sendMail({
        from: process.env.EMAIL_FROM || process.env.EMAIL_USER,
        to: recipientEmail,
        subject: `${requestType} Request ${decision} - SehatRazz`,
        html: `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; background-color: #f9fafb; border-radius: 10px;">
                <div style="background-color: #4f46e5; padding: 20px; border-radius: 10px 10px 0 0; text-align: center;">
                    <h1 style="color: white; margin: 0;">SehatRazz</h1>
                </div>
                <div style="background-color: white; padding: 30px; border-radius: 0 0 10px 10px;">
                    <h2 style="color: #111827; margin-top: 0;">${requestType} Request ${decision}</h2>
                    <p style="color: #4b5563; font-size: 16px;">Dear ${customerName},</p>
                    <p style="color: #4b5563; font-size: 16px;">Your ${requestType.toLowerCase()} request for order <strong>${order._id}</strong> has been <strong>${decision.toLowerCase()}</strong>.</p>
                    <div style="background-color: #f3f4f6; padding: 16px; border-radius: 8px; margin: 20px 0;">
                        <p style="margin: 6px 0; color: #374151;"><strong>Previous Status:</strong> ${previousStatus}</p>
                        <p style="margin: 6px 0; color: #374151;"><strong>Current Status:</strong> ${currentStatus}</p>
                        ${isApproved
                            ? `<p style="margin: 6px 0; color: #374151;">Your order status has been updated to <strong>Processing</strong>.</p>`
                            : `<p style="margin: 6px 0; color: #374151;">Your order status remains unchanged.</p>`}
                    </div>
                    ${adminNotes
                        ? `<div style="background-color: #fef3c7; border-left: 4px solid #f59e0b; padding: 15px; margin: 20px 0;"><p style="margin: 0; color: #92400e; font-weight: bold;">Admin Note:</p><p style="margin: 10px 0 0 0; color: #78350f;">${adminNotes}</p></div>`
                        : ''}
                    <p style="color: #4b5563; font-size: 16px; margin-top: 20px;">If you need help, please contact SehatRazz support.</p>
                </div>
            </div>
        `,
    });
};

export const createOrder = async (req, res) => {
    try {
        const userId = req.user?._id;
        const { items, paymentMethod, shippingDetails } = req.body;

        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized' });
        }

        if (!paymentMethod) {
            return res.status(400).json({ success: false, message: 'Payment method is required' });
        }

        const shippingValidationError = await validateShippingDetails(shippingDetails);
        if (shippingValidationError) {
            return res.status(400).json({ success: false, message: shippingValidationError });
        }

        const user = await User.findById(userId);
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        const { secureItems, totalAmount } = await buildSecureOrder(items);

        const order = new Order({
            user: userId,
            items: secureItems,
            totalAmount,
            paymentMethod,
            paymentStatus: 'Pending',
            shippingDetails,
            status: 'Pending',
        });

        await order.save();

        try {
            await adjustProductStock(secureItems, -1);
        } catch (stockError) {
            await Order.findByIdAndDelete(order._id);
            throw stockError;
        }

        user.cart = [];
        await user.save();

        res.status(201).json({ success: true, message: 'Order created successfully', order });
    } catch (error) {
        console.error('Create order error:', error);
        res.status(500).json({ success: false, message: error.message || 'Server error' });
    }
};

export const createOnlineOrder = async (req, res) => {
    try {
        const userId = req.user?._id;
        const { items, shippingDetails } = req.body;

        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized' });
        }

        const shippingValidationError = await validateShippingDetails(shippingDetails);
        if (shippingValidationError) {
            return res.status(400).json({ success: false, message: shippingValidationError });
        }

        const user = await User.findById(userId).select('name email');
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        const { secureItems, totalAmount } = await buildSecureOrder(items);

        const razorpay = getRazorpayInstance();
        const razorpayOrder = await razorpay.orders.create({
            amount: Math.round(totalAmount * 100),
            currency: 'INR',
            receipt: `receipt_${Date.now()}`,
            notes: { userId: String(userId) },
        });

        const order = new Order({
            user: userId,
            items: secureItems,
            totalAmount,
            paymentMethod: 'Razorpay',
            paymentStatus: 'Pending',
            shippingDetails,
            status: 'Pending',
            razorpayOrderId: razorpayOrder.id,
            reservation: {
                id: crypto.randomUUID(),
                status: 'Active',
                expiresAt: new Date(Date.now() + PAYMENT_RESERVATION_TTL_MS),
                reservedAt: new Date(),
            },
        });

        await order.save();

        try {
            const reservationItems = await reserveProductStock(secureItems);
            order.reservation.items = reservationItems;
            await order.save();
        } catch (stockError) {
            await Order.findByIdAndDelete(order._id);
            throw stockError;
        }

        return res.status(201).json({
            success: true,
            message: 'Online payment order created',
            orderId: order._id,
            keyId: getRazorpayKeyId(),
            razorpayOrderId: razorpayOrder.id,
            amount: razorpayOrder.amount,
            currency: razorpayOrder.currency,
            customer: {
                name: shippingDetails.fullName || user.name,
                email: shippingDetails.email || user.email,
                contact: shippingDetails.phone,
            },
        });
    } catch (error) {
        console.error('Create online order error:', error);
        res.status(500).json({ success: false, message: error.message || 'Server error' });
    }
};

export const verifyOnlinePayment = async (req, res) => {
    try {
        const userId = req.user?._id;
        const { orderId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;

        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized' });
        }

        if (!orderId || !razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
            return res.status(400).json({ success: false, message: 'Missing payment verification fields' });
        }

        const order = await Order.findById(orderId);
        if (!order) {
            return res.status(404).json({ success: false, message: 'Order not found' });
        }

        if (String(order.user) !== String(userId)) {
            return res.status(403).json({ success: false, message: 'Unauthorized access' });
        }

        if (!order.razorpayOrderId || order.razorpayOrderId !== razorpay_order_id) {
            return res.status(400).json({ success: false, message: 'Invalid Razorpay order ID' });
        }

        order.razorpayPaymentId = String(razorpay_payment_id || order.razorpayPaymentId || '');
        order.razorpaySignature = String(razorpay_signature || order.razorpaySignature || '');
        order.paymentVerification = {
            ...(order.paymentVerification || {}),
            attemptedAt: new Date(),
            lastEvent: 'client_verification_attempt',
        };

        if (!process.env.RAZORPAY_KEY_SECRET) {
            return res.status(500).json({ success: false, message: 'Razorpay secret not configured' });
        }

        const body = `${razorpay_order_id}|${razorpay_payment_id}`;
        const expectedSignature = crypto
            .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
            .update(body)
            .digest('hex');

        const receivedBuffer = Buffer.from(String(razorpay_signature));
        const expectedBuffer = Buffer.from(String(expectedSignature));

        const isValidSignature =
            receivedBuffer.length === expectedBuffer.length &&
            crypto.timingSafeEqual(receivedBuffer, expectedBuffer);

        if (!isValidSignature) {
            order.paymentStatus = 'Failed';
            order.status = 'Cancelled';
            order.paymentVerification.status = 'Failed';
            order.paymentVerification.failureReason = 'Invalid Razorpay payment signature';
            await releaseReservation(order, 'Payment signature verification failed');
            order.cancelReason = 'Payment verification failed';
            await order.save();
            return res.status(400).json({ success: false, message: 'Payment verification failed. Your order was cancelled; if your account was charged, the gateway will reconcile it.' , orderId: order._id });
        }

        if (order.paymentStatus === 'Paid') {
            return res.status(200).json({ success: true, message: 'Payment was already verified', order });
        }

        if (order.reservation?.status !== 'Active') {
            order.paymentStatus = 'Failed';
            order.status = 'Cancelled';
            order.paymentVerification.status = 'PendingReview';
            order.paymentVerification.failureReason = 'Payment received after reservation was released or expired';
            await order.save();
            return res.status(409).json({ success: false, message: 'Payment could not be confirmed because the stock reservation expired. Please contact support with your payment reference.', orderId: order._id });
        }

        const committed = await commitReservation(order);
        if (!committed) {
            order.paymentStatus = 'Failed';
            order.status = 'Cancelled';
            order.paymentVerification.status = 'PendingReview';
            order.paymentVerification.failureReason = 'Reservation could not be committed';
            await order.save();
            return res.status(409).json({ success: false, message: 'Payment needs reconciliation before the order can be confirmed. Please contact support.', orderId: order._id });
        }

        order.paymentStatus = 'Paid';
        order.status = 'Processing';
        order.paymentVerification.status = 'Verified';
        order.paymentVerification.failureReason = '';
        order.paidAt = new Date();
        await order.save();

        await User.findByIdAndUpdate(userId, { cart: [] });

        return res.status(200).json({ success: true, message: 'Payment verified successfully', order });
    } catch (error) {
        console.error('Verify online payment error:', error);
        try {
            const { orderId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
            const uncertainOrder = orderId ? await Order.findOne({ _id: orderId, user: req.user?._id }) : null;
            if (uncertainOrder) {
                uncertainOrder.razorpayOrderId = String(razorpay_order_id || uncertainOrder.razorpayOrderId || '');
                uncertainOrder.razorpayPaymentId = String(razorpay_payment_id || uncertainOrder.razorpayPaymentId || '');
                uncertainOrder.razorpaySignature = String(razorpay_signature || uncertainOrder.razorpaySignature || '');
                uncertainOrder.paymentStatus = 'Failed';
                uncertainOrder.paymentVerification = {
                    ...(uncertainOrder.paymentVerification || {}),
                    status: 'PendingReview',
                    attemptedAt: new Date(),
                    lastEvent: 'client_verification_error',
                    errorDetails: String(error?.message || 'Gateway verification error').slice(0, 500),
                };
                await uncertainOrder.save();
            }
        } catch (persistError) {
            console.error('Unable to persist uncertain payment result:', persistError);
        }
        return res.status(502).json({ success: false, message: 'Payment status could not be confirmed. We have saved the payment reference for reconciliation; please check your orders or contact support.' });
    }
};

export const getMyOrders = async (req, res) => {
    try {
        const userId = req.user?._id;

        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized' });
        }

        const orders = await Order.find({ user: userId })
            .populate('user', '-password')
            .sort({ createdAt: -1 });

        res.status(200).json({ success: true, orders });
    } catch (error) {
        console.error('Get orders error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

export const getOrderById = async (req, res) => {
    try {
        const { id } = req.params;
        const userId = req.user?._id;

        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized' });
        }

        const order = await Order.findById(id).populate('user', '-password');

        if (!order) {
            return res.status(404).json({ success: false, message: 'Order not found' });
        }

        if (order.user._id.toString() !== userId.toString()) {
            return res.status(403).json({ success: false, message: 'Unauthorized access' });
        }

        res.status(200).json({ success: true, order });
    } catch (error) {
        console.error('Get order error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

export const updateOrderStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const { status, paymentStatus, notes } = req.body;

        const existingOrder = await Order.findById(id);
        if (!existingOrder) {
            return res.status(404).json({ success: false, message: 'Order not found' });
        }

        const updateData = {};
        let sendEmail = false;

        if (status) {
            if (!['Pending', 'Processing', 'Shipped', 'Out for Delivery', 'Delivered', 'Cancelled'].includes(status)) {
                return res.status(400).json({ success: false, message: 'Invalid order status' });
            }
            updateData.status = status;
            if (status === 'Delivered') {
                const deliveredAt = new Date();
                updateData.deliveredAt = deliveredAt;
                updateData.returnDeadlineDate = new Date(deliveredAt.getTime() + 7 * 24 * 60 * 60 * 1000);
            }
            sendEmail = true;
        }

        if (paymentStatus) {
            if (!['Pending', 'Paid', 'Failed', 'Refund Pending', 'Refunded', 'Refund Rejected', 'Refund Failed'].includes(paymentStatus)) {
                return res.status(400).json({ success: false, message: 'Invalid payment status' });
            }
            updateData.paymentStatus = paymentStatus;
        }

        if (notes !== undefined) {
            updateData.notes = notes;
        }

        const order = await Order.findByIdAndUpdate(
            id,
            updateData,
            { new: true }
        ).populate('user', '-password');

        if (updateData.status === 'Cancelled' && existingOrder.status !== 'Cancelled') {
            await adjustProductStock(existingOrder.items, 1);
        }

        if (sendEmail && order.shippingDetails && order.shippingDetails.email) {
            try {
                const transporter = process.env.EMAIL_HOST
                    ? nodemailer.createTransport({
                        host: process.env.EMAIL_HOST,
                        port: Number(process.env.EMAIL_PORT) || 587,
                        secure: process.env.EMAIL_SECURE === 'true',
                        auth: {
                            user: process.env.EMAIL_USER,
                            pass: process.env.EMAIL_PASS,
                        },
                    })
                    : nodemailer.createTransport({
                        service: 'gmail',
                        auth: {
                            user: process.env.EMAIL_USER,
                            pass: process.env.EMAIL_PASS,
                        },
                    });

                const statusColors = {
                    Pending: '#f97316',
                    Processing: '#eab308',
                    Shipped: '#3b82f6',
                    Delivered: '#22c55e',
                    Cancelled: '#ef4444',
                };

                await transporter.sendMail({
                    from: process.env.EMAIL_FROM || process.env.EMAIL_USER,
                    to: order.shippingDetails.email,
                    subject: 'Order Status Update - SehatRazz',
                    html: `
                        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; background-color: #f9fafb; border-radius: 10px;">
                            <div style="background-color: #4f46e5; padding: 20px; border-radius: 10px 10px 0 0; text-align: center;">
                                <h1 style="color: white; margin: 0;">SehatRazz</h1>
                            </div>
                            <div style="background-color: white; padding: 30px; border-radius: 0 0 10px 10px;">
                                <h2 style="color: #111827; margin-top: 0;">Order Status Update</h2>
                                <p style="color: #4b5563; font-size: 16px;">Dear ${order.shippingDetails.fullName},</p>
                                <p style="color: #4b5563; font-size: 16px;">Your order has been updated:</p>
                                <div style="background-color: #f3f4f6; padding: 20px; border-radius: 8px; margin: 20px 0;">
                                    <p style="margin: 5px 0; color: #6b7280;"><strong>Order ID:</strong> ${order._id}</p>
                                    <p style="margin: 5px 0; color: #6b7280;"><strong>Total Amount:</strong> ₹${order.totalAmount}</p>
                                    <p style="margin: 5px 0; color: #6b7280;">
                                        <strong>Status:</strong>
                                        <span style="background-color: ${statusColors[status] || '#6b7280'}; color: white; padding: 4px 12px; border-radius: 20px; font-weight: bold;">
                                            ${status}
                                        </span>
                                    </p>
                                </div>
                                ${notes ? `
                                    <div style="background-color: #fef3c7; border-left: 4px solid #f59e0b; padding: 15px; margin: 20px 0;">
                                        <p style="margin: 0; color: #92400e; font-weight: bold;">Note from SehatRazz:</p>
                                        <p style="margin: 10px 0 0 0; color: #78350f;">${notes}</p>
                                    </div>
                                ` : ''}
                                <p style="color: #4b5563; font-size: 16px; margin-top: 20px;">Thank you for shopping with us!</p>
                                <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #e5e7eb; text-align: center;">
                                    <p style="color: #9ca3af; font-size: 14px; margin: 0;">© 2026 SehatRazz. All rights reserved.</p>
                                </div>
                            </div>
                        </div>
                    `,
                });
            } catch (emailError) {
                console.error('Failed to send email notification:', emailError);
            }
        }

        return res.status(200).json({ success: true, message: 'Order updated successfully', order });
    } catch (error) {
        console.error('Update order error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

export const cancelOrder = async (req, res) => {
    try {
        const { id } = req.params;
        const userId = req.user?._id;
        const { reason } = req.body;

        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized' });
        }

        const order = await Order.findById(id);

        if (!order) {
            return res.status(404).json({ success: false, message: 'Order not found' });
        }

        if (String(order.user) !== String(userId)) {
            return res.status(403).json({ success: false, message: 'Unauthorized access' });
        }

        if (!['Pending', 'Processing'].includes(order.status)) {
            return res.status(400).json({ success: false, message: `Cannot request cancellation for order with status: ${order.status}` });
        }

        const cancelRequestStatus = String(order.cancelRequest?.status || 'None');
        if (cancelRequestStatus === 'Requested') {
            return res.status(409).json({ success: false, message: 'Cancellation request is already pending' });
        }

        order.cancelRequest = {
            ...(order.cancelRequest || {}),
            status: 'Requested',
            reason: sanitizeOrderText(reason || 'User requested cancellation', 300),
            requestDate: new Date(),
            decisionDate: null,
            adminNotes: '',
            decidedBy: '',
        };
        await order.save();

        return res.status(200).json({
            success: true,
            message: 'Cancellation request submitted for admin approval',
            order,
        });
    } catch (error) {
        console.error('Cancel order error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

export const listCancelRequests = async (req, res) => {
    try {
        const status = String(req.query.status || 'Requested').trim();
        const query = {
            'cancelRequest.status': status === 'all' ? { $ne: 'None' } : status,
        };

        const orders = await Order.find(query)
            .populate('user', 'name email')
            .sort({ updatedAt: -1, createdAt: -1 });

        return res.status(200).json({ success: true, orders, count: orders.length });
    } catch (error) {
        console.error('List cancel requests error:', error);
        return res.status(500).json({ success: false, message: 'Failed to fetch cancel requests' });
    }
};

export const listRefunds = async (req, res) => {
    try {
        const status = String(req.query.status || 'all').trim();
        const query = status === 'all'
            ? { 'refund.status': { $in: ['Initiated', 'Processed', 'Failed'] } }
            : { 'refund.status': status };
        const orders = await Order.find(query)
            .populate('user', 'name email')
            .sort({ 'refund.initiatedAt': -1, updatedAt: -1 });

        return res.status(200).json({ success: true, orders, count: orders.length });
    } catch (error) {
        console.error('List refunds error:', error);
        return res.status(500).json({ success: false, message: 'Failed to fetch refunds' });
    }
};

export const approveCancelRequest = async (req, res) => {
    try {
        const { id } = req.params;
        const adminNotes = sanitizeOrderText(req.body?.adminNotes, 500);

        const order = await Order.findById(id);
        if (!order) {
            return res.status(404).json({ success: false, message: 'Order not found' });
        }

        if (String(order.cancelRequest?.status || 'None') !== 'Requested') {
            return res.status(400).json({ success: false, message: 'No pending cancellation request' });
        }

        if (!['Pending', 'Processing'].includes(String(order.status || ''))) {
            return res.status(400).json({
                success: false,
                message: `Cancellation is only allowed before shipment (current status: ${order.status})`,
            });
        }

        if (String(order.paymentStatus || '') === 'Paid' && !isOnlinePaidOrder(order)) {
            return res.status(400).json({
                success: false,
                message: 'Paid COD orders are not eligible for refunds',
            });
        }

        const previousStatus = order.status;

        order.cancelRequest = {
            ...(order.cancelRequest || {}),
            status: 'Approved',
            decisionDate: new Date(),
            adminNotes,
            decidedBy: String(req.admin?.id || 'admin'),
        };
        order.status = 'Cancelled';
        order.cancelReason = order.cancelRequest.reason || 'Admin approved cancellation';

        if (order.reservation?.status === 'Active') {
            await releaseReservation(order, 'Order cancellation approved');
        } else if (!isOnlinePaidOrder(order) || ['Committed', 'None', undefined].includes(order.reservation?.status)) {
            // COD and legacy online orders permanently deducted stock before reservations existed.
            await adjustProductStock(order.items, 1);
        }

        if (isOnlinePaidOrder(order) && String(order.paymentStatus || '') === 'Paid') {
            order.paymentStatus = 'Refund Pending';
            await order.save();

            const refundResult = await processOnlineOrderRefund(order, adminNotes);
            if (!refundResult.ok) {
                await order.save();
                return res.status(502).json({
                    success: false,
                    message: refundResult.message || 'Failed to process online refund',
                    order,
                });
            }
        }

        await order.save();

        return res.status(200).json({
            success: true,
            message: 'Cancellation approved',
            order,
            previousStatus,
        });
    } catch (error) {
        console.error('Approve cancel request error:', error);
        return res.status(500).json({ success: false, message: 'Failed to approve cancellation request' });
    }
};

export const rejectCancelRequest = async (req, res) => {
    try {
        const { id } = req.params;
        const adminNotes = sanitizeOrderText(req.body?.adminNotes, 500);

        const order = await Order.findById(id);
        if (!order) {
            return res.status(404).json({ success: false, message: 'Order not found' });
        }

        if (String(order.cancelRequest?.status || 'None') !== 'Requested') {
            return res.status(400).json({ success: false, message: 'No pending cancellation request' });
        }

        order.cancelRequest = {
            ...(order.cancelRequest || {}),
            status: 'Rejected',
            decisionDate: new Date(),
            adminNotes,
            decidedBy: String(req.admin?.id || 'admin'),
        };

        await order.save();

        return res.status(200).json({ success: true, message: 'Cancellation rejected', order });
    } catch (error) {
        console.error('Reject cancel request error:', error);
        return res.status(500).json({ success: false, message: 'Failed to reject cancellation request' });
    }
};

export const getAllOrders = async (req, res) => {
    const orders = await Order.find().populate('user').sort({ createdAt: 1 });
    return res.json({ success: true, orders });
};

export const requestReturn = async (req, res) => {
    try {
        const { id } = req.params;
        const userId = req.user?._id;
        const { reason } = req.body;

        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized' });
        }

        if (!reason || reason.trim() === '') {
            return res.status(400).json({ success: false, message: 'Return reason is required' });
        }

        const order = await Order.findById(id);

        if (!order) {
            return res.status(404).json({ success: false, message: 'Order not found' });
        }

        if (String(order.user) !== String(userId)) {
            return res.status(403).json({ success: false, message: 'Unauthorized access' });
        }

        if (order.status !== 'Delivered') {
            return res.status(400).json({ success: false, message: 'Only delivered orders can be returned' });
        }

        if (!isOnlinePaidOrder(order) || String(order.paymentStatus || '') !== 'Paid') {
            return res.status(400).json({
                success: false,
                message: 'Only paid Razorpay orders are eligible for return refunds',
            });
        }

        const returnDeadline = order.returnDeadlineDate || new Date(order.deliveredAt?.getTime() + 7 * 24 * 60 * 60 * 1000);
        if (new Date() > returnDeadline) {
            return res.status(400).json({ success: false, message: 'Return window has expired (7 days from delivery)' });
        }

        order.returnRequest = {
            status: 'Requested',
            reason: reason,
            requestDate: new Date()
        };
        await order.save();

        return res.status(200).json({ success: true, message: 'Return request submitted', order });
    } catch (error) {
        console.error('Request return error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

export const requestReplace = async (req, res) => {
    try {
        const { id } = req.params;
        const userId = req.user?._id;
        const { reason } = req.body;

        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized' });
        }

        if (!reason || reason.trim() === '') {
            return res.status(400).json({ success: false, message: 'Replacement reason is required' });
        }

        const order = await Order.findById(id);

        if (!order) {
            return res.status(404).json({ success: false, message: 'Order not found' });
        }

        if (String(order.user) !== String(userId)) {
            return res.status(403).json({ success: false, message: 'Unauthorized access' });
        }

        if (order.status !== 'Delivered') {
            return res.status(400).json({ success: false, message: 'Only delivered orders can be replaced' });
        }

        const replaceDeadline = order.returnDeadlineDate || new Date(order.deliveredAt?.getTime() + 7 * 24 * 60 * 60 * 1000);
        if (new Date() > replaceDeadline) {
            return res.status(400).json({ success: false, message: 'Replacement window has expired (7 days from delivery)' });
        }

        order.replaceRequest = {
            status: 'Requested',
            reason: reason,
            requestDate: new Date()
        };
        await order.save();

        return res.status(200).json({ success: true, message: 'Replacement request submitted', order });
    } catch (error) {
        console.error('Request replace error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

export const approveReturn = async (req, res) => {
    try {
        const { id } = req.params;
        const { adminNotes } = req.body;

        const order = await Order.findById(id);

        if (!order) {
            return res.status(404).json({ success: false, message: 'Order not found' });
        }

        if (!order.returnRequest || order.returnRequest.status !== 'Requested') {
            return res.status(400).json({ success: false, message: 'No pending return request' });
        }

        const previousStatus = order.status;

        order.returnRequest = {
            ...order.returnRequest,
            status: 'Approved',
            approvalDate: new Date(),
            adminNotes: adminNotes || ''
        };

        if (!isOnlinePaidOrder(order) || String(order.paymentStatus || '') !== 'Paid') {
            return res.status(400).json({
                success: false,
                message: 'Only paid Razorpay orders are eligible for a return refund',
            });
        }

        order.paymentStatus = 'Refund Pending';
        order.status = 'Processing';

        const refundResult = await processOnlineOrderRefund(order, adminNotes);
        if (!refundResult.ok) {
            await order.save();
            return res.status(502).json({
                success: false,
                message: refundResult.message || 'Failed to process return refund',
                order,
            });
        }

        await order.save();

        try {
            await sendRequestDecisionEmail({
                order,
                requestType: 'Return',
                decision: 'Approved',
                adminNotes: adminNotes || '',
                previousStatus,
            });
        } catch (emailError) {
            console.error('Failed to send return approval email:', emailError);
        }

        return res.status(200).json({ success: true, message: 'Return approved and refund initiated; awaiting Razorpay confirmation', order });
    } catch (error) {
        console.error('Approve return error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

export const rejectReturn = async (req, res) => {
    try {
        const { id } = req.params;
        const { adminNotes } = req.body;

        const order = await Order.findById(id);

        if (!order) {
            return res.status(404).json({ success: false, message: 'Order not found' });
        }

        if (!order.returnRequest || order.returnRequest.status !== 'Requested') {
            return res.status(400).json({ success: false, message: 'No pending return request' });
        }

        const previousStatus = order.status;

        order.returnRequest = {
            ...order.returnRequest,
            status: 'Rejected',
            approvalDate: new Date(),
            adminNotes: adminNotes || ''
        };
        await order.save();

        try {
            await sendRequestDecisionEmail({
                order,
                requestType: 'Return',
                decision: 'Rejected',
                adminNotes: adminNotes || '',
                previousStatus,
            });
        } catch (emailError) {
            console.error('Failed to send return rejection email:', emailError);
        }

        return res.status(200).json({ success: true, message: 'Return request rejected', order });
    } catch (error) {
        console.error('Reject return error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

export const approveReplace = async (req, res) => {
    try {
        const { id } = req.params;
        const { adminNotes } = req.body;

        const order = await Order.findById(id);

        if (!order) {
            return res.status(404).json({ success: false, message: 'Order not found' });
        }

        if (!order.replaceRequest || order.replaceRequest.status !== 'Requested') {
            return res.status(400).json({ success: false, message: 'No pending replacement request' });
        }

        const previousStatus = order.status;

        order.replaceRequest = {
            ...order.replaceRequest,
            status: 'Approved',
            approvalDate: new Date(),
            adminNotes: adminNotes || ''
        };
        order.status = 'Processing';
        await order.save();

        try {
            await sendRequestDecisionEmail({
                order,
                requestType: 'Exchange',
                decision: 'Approved',
                adminNotes: adminNotes || '',
                previousStatus,
            });
        } catch (emailError) {
            console.error('Failed to send exchange approval email:', emailError);
        }

        return res.status(200).json({ success: true, message: 'Replacement request approved and order moved to Processing', order });
    } catch (error) {
        console.error('Approve replace error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

export const rejectReplace = async (req, res) => {
    try {
        const { id } = req.params;
        const { adminNotes } = req.body;

        const order = await Order.findById(id);

        if (!order) {
            return res.status(404).json({ success: false, message: 'Order not found' });
        }

        if (!order.replaceRequest || order.replaceRequest.status !== 'Requested') {
            return res.status(400).json({ success: false, message: 'No pending replacement request' });
        }

        const previousStatus = order.status;

        order.replaceRequest = {
            ...order.replaceRequest,
            status: 'Rejected',
            approvalDate: new Date(),
            adminNotes: adminNotes || ''
        };
        await order.save();

        try {
            await sendRequestDecisionEmail({
                order,
                requestType: 'Exchange',
                decision: 'Rejected',
                adminNotes: adminNotes || '',
                previousStatus,
            });
        } catch (emailError) {
            console.error('Failed to send exchange rejection email:', emailError);
        }

        return res.status(200).json({ success: true, message: 'Replacement request rejected', order });
    } catch (error) {
        console.error('Reject replace error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};
