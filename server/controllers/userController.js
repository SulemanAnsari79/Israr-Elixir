import User from '../models/userModel.js';
import Order from '../models/orderModel.js';
import Notice from '../models/noticeModel.js';
import bcrypt from 'bcrypt';
import { signAccessToken, verifyAccessToken } from '../utils/jwt.js';
import nodemailer from 'nodemailer';
import crypto from 'crypto';
import { OAuth2Client } from 'google-auth-library';
import { v2 as cloudinary } from 'cloudinary';
import { validatePasswordStrength } from '../utils/passwordValidator.js';
import { AUTH_COOKIE_NAME, clearAuthCookie, clearResetAuthCookie, RESET_AUTH_COOKIE_NAME, setAuthCookie, setResetAuthCookie } from '../utils/authCookie.js';
import Session from '../models/sessionModel.js';
import { getCurrentPolicyConsent } from '../config/policyConsent.js';

const createToken = (id, role = "user", sessionVersion = 0, sessionId) => {
    return signAccessToken({ _id: id, role, sessionVersion, sessionId });
};

const createSession = async (userId, req) => {
    const sessionId = crypto.randomUUID();
    await Session.create({
        userId,
        sessionId,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        ipAddress: req.ip,
        userAgent: req.get("user-agent") || "",
    });
    return sessionId;
};

const googleClient = new OAuth2Client();

export const googleLogin = async (req, res) => {
    try {
        const { credential, termsConsent } = req.body;
        const clientId = process.env.GOOGLE_CLIENT_ID;

        if (!clientId) {
            return res.status(500).json({ success: false, message: 'Google sign-in is not configured' });
        }
        if (!credential) {
            return res.status(400).json({ success: false, message: 'Google credential is required' });
        }

        const ticket = await googleClient.verifyIdToken({ idToken: credential, audience: clientId });
        const payload = ticket.getPayload();
        if (!payload?.sub || !payload.email || !payload.email_verified) {
            return res.status(401).json({ success: false, message: 'Unable to verify Google account' });
        }

        let user = await User.findOne({ email: payload.email.toLowerCase() });
        if (user?.role && user.role !== 'user') {
            return res.status(403).json({ success: false, message: 'This account cannot use Google sign-in' });
        }

        if (!user) {
            if (termsConsent !== true) {
                return res.status(400).json({ success: false, message: 'You must agree to the Terms & Conditions and Privacy Policy' });
            }

            const policyConsent = getCurrentPolicyConsent();
            user = await User.create({
                name: payload.name || payload.email.split('@')[0],
                email: payload.email.toLowerCase(),
                password: await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10),
                googleId: payload.sub,
                authProvider: 'google',
                image: payload.picture || '',
                termsConsent: {
                    accepted: true,
                    ...policyConsent,
                    acceptedAt: new Date(),
                },
            });
        } else if (!user.googleId || user.authProvider !== 'google') {
            user.googleId = payload.sub;
            user.authProvider = 'google';
            if (!user.image && payload.picture) user.image = payload.picture;
            await user.save();
        }

        const sessionId = await createSession(user._id, req);
        const token = createToken(user._id, 'user', user.sessionVersion, sessionId);
        setAuthCookie(res, token);
        return res.status(200).json({
            success: true,
            message: 'Signed in with Google successfully',
            user: { _id: user._id, name: user.name, email: user.email, role: 'user', image: user.image }
        });
    } catch (error) {
        console.error('Google sign-in error:', error);
        return res.status(401).json({ success: false, message: 'Google sign-in failed' });
    }
};

export const register = async (req, res) => {
    try {
        const name = req.body.name?.trim();
        const email = req.body.email?.trim().toLowerCase();
        const { password } = req.body;

        // Validate required fields
        if (!name || !email || !password) {
            return res.status(400).json({ success: false, message: 'All fields are required' });
        }

        if (req.body.termsConsent !== true) {
            return res.status(400).json({ success: false, message: 'You must agree to the Terms & Conditions and Privacy Policy' });
        }

        // Basic email validation
        if (!email.includes('@')) {
            return res.status(400).json({ success: false, message: 'Invalid email format' });
        }

        // Validate password strength
        const passwordValidation = validatePasswordStrength(password);
        if (!passwordValidation.isValid) {
            return res.status(400).json({ 
                success: false, 
                message: 'Password does not meet security requirements',
                issues: passwordValidation.issues
            });
        }

        // Check if user already exists
        const existingUser = await User.findOne({ email });
        if (existingUser) {
            return res.status(400).json({ success: false, message: 'User already exists' });
        }

        // Hash password with salt rounds
        const hashedPassword = await bcrypt.hash(password, 10);

        // Create new user
        const policyConsent = getCurrentPolicyConsent();
        const newUser = new User({
            name,
            email,
            password: hashedPassword,
            termsConsent: {
                accepted: true,
                ...policyConsent,
                acceptedAt: new Date(),
            },
        });
        await newUser.save();

        res.status(201).json({ success: true, message: 'User registered successfully' });
    } catch (error) {
        console.error('Registration error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

export const login = async (req, res) => {
    try {
        const email = req.body.email?.trim().toLowerCase();
        const { password } = req.body;

        if (!email || !password) {
            return res.status(400).json({ success: false, message: 'Email and password required' });
        }

        const user = await User.findOne({ email });
        if (!user) {
            return res.status(401).json({ success: false, message: 'Invalid email or password' });
        }

        if (user.isDeleted || user.isActive === false) {
            return res.status(403).json({ success: false, message: 'This account is not active' });
        }

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return res.status(401).json({ success: false, message: 'Invalid email or password' });
        }

        const sessionId = await createSession(user._id, req);
        const token = createToken(user._id, "user", user.sessionVersion, sessionId);
        setAuthCookie(res, token);
         
        res.status(200).json
        ({
            success: true,
            message: 'Logged in successfully',
            user: { _id: user._id, name: user.name, email: user.email, role: "user" }
        });
    } catch (error) {
    // console.error('Login error:', error);
       return res.status(500).json({
        success: false,
        message: "Server error"
    });
    }
};

export const logout = async (req, res) => {
    try {
        const token = req.cookies?.[AUTH_COOKIE_NAME];
        if (token) {
            try {
                const decodedToken = verifyAccessToken(token);
                if (decodedToken.role !== "admin" && decodedToken._id) {
                    if (decodedToken.sessionId) {
                        await Session.findOneAndUpdate(
                            { sessionId: decodedToken.sessionId, revokedAt: null },
                            { revokedAt: new Date() }
                        );
                    } else {
                        await User.findByIdAndUpdate(decodedToken._id, { $inc: { sessionVersion: 1 } });
                    }
                }
            } catch (error) {
                if (!['TokenExpiredError', 'JsonWebTokenError'].includes(error.name)) {
                    console.error('Session revocation error:', error);
                }
            }
        }
        clearAuthCookie(res);
        res.status(200).json({ success: true, message: 'User logged out successfully' });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

export const getCurrentSession = async (req, res) => {
    try {
        if (req.user?.role === 'admin') {
            return res.status(200).json({
                success: true,
                user: {
                    _id: req.user._id || req.user.id,
                    name: req.user.name || 'Admin',
                    email: req.user.email,
                    role: 'admin'
                }
            });
        }

        const user = await User.findById(req.user?._id).select(
            '_id name email role address city state zipCode phone image isActive createdAt updatedAt'
        ).lean();
        if (!user) {
            return res.status(401).json({ success: false, message: 'User not found' });
        }

        return res.status(200).json({ success: true, user });
    } catch (error) {
        // console.error('Get current session error:', error);
        return res.status(500).json({ success: false, message: 'Server error' });
    }
};

export const createUser = async (req, res) => {
    try {
        const { name, email, password, role, address, phone, city, state, zipCode } = req.body;
        if (!name || !email || !password) {
            return res.status(400).json({ success: false, message: 'Name, email, and password are required' });
        }
        if (!email.includes('@')) {
            return res.status(400).json({ success: false, message: 'Invalid email format' });
        }
        
        // Validate password strength
        const passwordValidation = validatePasswordStrength(password);
        if (!passwordValidation.isValid) {
            return res.status(400).json({ 
                success: false, 
                message: 'Password does not meet security requirements',
                issues: passwordValidation.issues
            });
        }
        
        const existingUser = await User.findOne({ email });
        if (existingUser) {
            return res.status(400).json({ success: false, message: 'User already exists' });
        }
        const hashedPassword = await bcrypt.hash(password, 10);
        const newUser = new User({ name, email, password: hashedPassword, role: role || 'user', address, phone, city, state, zipCode });
        await newUser.save();
        res.status(201).json({ success: true, message: 'User created successfully', user: { _id: newUser._id, name: newUser.name, email: newUser.email, role: newUser.role } });
    }
    catch (error) {
        console.error('Create user error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

export const getUserProfile = async (req, res) => {
    try {
        const userId = req.user?.id;
        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized' });
        }

        const user = await User.findById(userId).select('-password');
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        res.status(200).json({ success: true, user });
    } catch (error) {
        console.error('Get profile error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

export const updateUserProfile = async (req, res) => {
    try {
        const userId = req.user?._id;
        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized' });
        }

        const { name, address, phone, city, state, zipCode } = req.body;
        const updateData = {};

        if (name) updateData.name = name;
        if (address) updateData.address = address;
        if (phone) updateData.phone = phone;
        if (city) updateData.city = city;
        if (state) updateData.state = state;
        if (zipCode) updateData.zipCode = zipCode;

        const updatedUser = await User.findByIdAndUpdate(userId, updateData,{ new: true, runValidators: true }).select('-password');

        res.status(200).json({ success: true, message: 'Profile updated successfully', user: updatedUser });
    } catch (error) {
        console.error('Update profile error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

export const uploadProfileImage = async (req, res) => {
    try {
        const userId = req.user?._id;
        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized' });
        }

        if (!req.file) {
            return res.status(400).json({ success: false, message: 'No image file provided' });
        }

        // Upload image to Cloudinary
        const uploadStream = cloudinary.uploader.upload_stream(
            {
                folder: 'sehatrazz/profiles',
                resource_type: 'auto'
            },
            async (error, result) => {
                if (error) {
                    console.error('Cloudinary upload error:', error);
                    return res.status(500).json({ success: false, message: 'Failed to upload image' });
                }

                try {
                    
                    const updatedUser = await User.findByIdAndUpdate(
                        userId,
                        { image: result.secure_url },
                        { new: true }
                    ).select('-password');

                    res.status(200).json({
                        success: true,
                        message: 'Profile image uploaded successfully',
                        image: result.secure_url,
                        user: updatedUser
                    });
                } catch (dbError) {
                    console.error('Database update error:', dbError);
                    res.status(500).json({ success: false, message: 'Failed to save image URL' });
                }
            }
        );

        // End stream with buffer
        uploadStream.end(req.file.buffer);
    } catch (error) {
        console.error('Upload profile image error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

export const getAllUsers = async (req,res)=>{
  try{
    const users = await User.find().select("-password").sort({ createdAt: -1 });
    res.json(users);
  }catch(err){
    res.status(500).json({message:"Server error"});
  }
};

export const updateUser = async (req,res)=>{
  try{
    const { name, email, phone, address, city, state, zipCode, role, isActive } = req.body;
    const updateData = {};

    if (name) updateData.name = name;
    if (email) updateData.email = email;
    if (phone) updateData.phone = phone;
    if (address) updateData.address = address;
    if (city) updateData.city = city;
    if (state) updateData.state = state;
    if (zipCode) updateData.zipCode = zipCode;
    if (role) updateData.role = role;
    if (isActive !== undefined) {
      updateData.isActive = isActive;
      if (isActive === false) updateData.$inc = { sessionVersion: 1 };
    }

    const user = await User.findByIdAndUpdate(
      req.params.id,
      updateData,
      {new: true, runValidators: true}
    );
    res.status(200).json({ success: true, message: 'User updated successfully', user });
  }catch(err){
    console.error('Update user error:', err);
    res.status(500).json({success: false, message:"Update failed"});
  }
};

export const deleteUser = async (req,res)=>{
  try{
    const userId = req.params.id;
    
    // Soft delete user
    const user = await User.findByIdAndUpdate(
      userId,
      {
        isDeleted: true,
        $inc: { sessionVersion: 1 },
        deletedAt: new Date(),
        deletedReason: 'User account deleted by admin'
      },
      { new: true }
    );

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    
    // Soft delete all user's orders
    await Order.updateMany(
      { user: userId },
      {
        isDeleted: true,
        deletedAt: new Date(),
        deletedReason: 'Deleted with user account'
      }
    );
     
    res.json({ success: true, message: 'User and associated data deleted successfully' });
  }catch(err){
    console.error('Delete user error:', err);
    res.status(500).json({ success: false, message: 'Delete failed' });
  }
};

export const changePassword = async (req, res) => {
    try {
        const userId = req.user?._id;
        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized' });
        }
        const { currentPassword, newPassword } = req.body;
        if (!currentPassword || !newPassword) {
            return res.status(400).json({ success: false, message: 'Current and new passwords are required' });
        }
        
        // Validate new password strength
        const passwordValidation = validatePasswordStrength(newPassword);
        if (!passwordValidation.isValid) {
            return res.status(400).json({ 
                success: false, 
                message: 'New password does not meet security requirements',
                issues: passwordValidation.issues
            });
        }
        
        const user = await User.findById(userId);
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }
        const isMatch = await bcrypt.compare(currentPassword, user.password);
        if (!isMatch) {
            return res.status(401).json({ success: false, message: 'Current password is incorrect' });
        }
        const hashedNewPassword = await bcrypt.hash(newPassword, 10);
        user.password = hashedNewPassword;
        user.sessionVersion += 1;
        await user.save();
        res.status(200).json({ success: true, message: 'Password changed successfully' });
    }
    catch (error) {
        console.error('Change password error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

export const deleteAccount = async (req, res) => {
    try {
        const userId = req.user?._id;
        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized' });
        }
        const { password } = req.body;
        if (!password) {
            return res.status(400).json({ success: false, message: 'Password is required to delete account' });
        }
        const user = await User.findById(userId);
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }
        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return res.status(401).json({ success: false, message: 'Password is incorrect' });
        }
        
        const deletionDate = user.deletedAt || new Date();
        await User.findOneAndUpdate(
            { _id: userId, isDeleted: { $ne: true } },
            {
                $set: {
                    isDeleted: true,
                    deletedAt: deletionDate,
                    deletedReason: 'User self-deleted account'
                },
                $inc: { sessionVersion: 1 }
            }
        );
        
        // Soft delete all user's orders
        await Order.updateMany(
            { user: userId },
            {
                isDeleted: true,
                deletedAt: deletionDate,
                deletedReason: 'Deleted with user account'
            }
        );
        
        clearAuthCookie(res);
        res.status(200).json({ success: true, message: 'Account and associated data deleted successfully' });
    }
    catch (error) {
        console.error('Delete account error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

export const sendForgotPasswordOtp = async (req, res) => {
    try {
        const { email } = req.body;

        if (!email) {
            return res.status(400).json({ success: false, message: 'Email is required' });
        }

        const user = await User.findOne({ email });
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found with this email' });
        }

        if (!process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
            return res.status(500).json({
                success: false,
                message: 'Email service is not configured. Please set EMAIL_USER and EMAIL_PASS in server .env'
            });
        }

        const otp = crypto.randomInt(100000, 1000000).toString();
        const otpExpiry = new Date(Date.now() + 10 * 60 * 1000);
        const resetFlowId = crypto.randomUUID();

        user.forgotPasswordOtp = otp;
        user.forgotPasswordOtpExpiry = otpExpiry;
        user.forgotPasswordOtpVerified = false;
        user.forgotPasswordResetFlowId = resetFlowId;
        user.forgotPasswordResetAuthDigest = '';
        user.forgotPasswordResetAuthExpiry = null;
        user.forgotPasswordResetAuthConsumed = false;
        await user.save();
        clearResetAuthCookie(res);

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

        await transporter.sendMail({
            from: process.env.EMAIL_FROM || process.env.EMAIL_USER,
            to: email,
            subject: 'SehatRazz Password Reset OTP',
            html: `
                <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
                    <h2 style="color: #4f46e5;">Password Reset OTP</h2>
                    <p>Your OTP for resetting your SehatRazz account password is:</p>
                    <h1 style="letter-spacing: 6px; color: #111827;">${otp}</h1>
                    <p>This OTP will expire in 10 minutes.</p>
                    <p>If you did not request this, please ignore this email.</p>
                </div>
            `,
        });

        res.status(200).json({ success: true, message: 'OTP sent to your email successfully' });
    } catch (error) {
        console.error('Send forgot password OTP error:', error);
        res.status(500).json({ success: false, message: 'Failed to send OTP' });
    }
};

export const verifyForgotPasswordOtp = async (req, res) => {
    try {
        const { email, otp } = req.body;

        if (!email || !otp) {
            return res.status(400).json({ success: false, message: 'Email and OTP are required' });
        }

        const user = await User.findOne({ email });
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        if (!user.forgotPasswordOtp || !user.forgotPasswordOtpExpiry) {
            return res.status(400).json({ success: false, message: 'Please request OTP first' });
        }

        if (user.forgotPasswordOtpExpiry < new Date()) {
            user.forgotPasswordOtp = '';
            user.forgotPasswordOtpExpiry = null;
            user.forgotPasswordOtpVerified = false;
            user.forgotPasswordResetAuthDigest = '';
            user.forgotPasswordResetAuthExpiry = null;
            user.forgotPasswordResetAuthConsumed = true;
            await user.save();
            clearResetAuthCookie(res);
            return res.status(400).json({ success: false, message: 'OTP has expired. Please request a new OTP' });
        }

        if (user.forgotPasswordOtp !== otp) {
            return res.status(400).json({ success: false, message: 'Invalid OTP' });
        }

        const resetSecret = crypto.randomBytes(32).toString('hex');
        user.forgotPasswordOtpVerified = true;
        user.forgotPasswordResetAuthDigest = crypto.createHash('sha256').update(resetSecret).digest('hex');
        user.forgotPasswordResetAuthExpiry = new Date(Date.now() + 10 * 60 * 1000);
        user.forgotPasswordResetAuthConsumed = false;
        await user.save();
        setResetAuthCookie(res, resetSecret);

        res.status(200).json({ success: true, message: 'OTP verified successfully' });
    } catch (error) {
        console.error('Verify forgot password OTP error:', error);
        res.status(500).json({ success: false, message: 'Failed to verify OTP' });
    }
};

export const resetPasswordWithOtp = async (req, res) => {
    try {
        const { email, newPassword } = req.body;

        if (!email || !newPassword) {
            return res.status(400).json({ success: false, message: 'Email and new password are required' });
        }

        // Validate password strength
        const passwordValidation = validatePasswordStrength(newPassword);
        if (!passwordValidation.isValid) {
            return res.status(400).json({ 
                success: false, 
                message: 'Password does not meet security requirements',
                issues: passwordValidation.issues
            });
        }

        const user = await User.findOne({ email });
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        const resetSecret = req.cookies?.[RESET_AUTH_COOKIE_NAME];
        if (!resetSecret) {
            return res.status(401).json({ success: false, message: 'Password reset authorization is missing or expired. Please verify OTP again' });
        }

        const hashedPassword = await bcrypt.hash(newPassword, 10);
        const resetDigest = crypto.createHash('sha256').update(resetSecret).digest('hex');
        const consumedUser = await User.findOneAndUpdate(
            {
                _id: user._id,
                forgotPasswordResetFlowId: { $ne: '' },
                forgotPasswordResetAuthDigest: resetDigest,
                forgotPasswordResetAuthExpiry: { $gt: new Date() },
                forgotPasswordResetAuthConsumed: false,
                forgotPasswordOtpVerified: true,
            },
            {
                $set: {
                    password: hashedPassword,
                    forgotPasswordOtp: '',
                    forgotPasswordOtpExpiry: null,
                    forgotPasswordOtpVerified: false,
                    forgotPasswordResetFlowId: '',
                    forgotPasswordResetAuthDigest: '',
                    forgotPasswordResetAuthExpiry: null,
                    forgotPasswordResetAuthConsumed: true,
                },
                $inc: { sessionVersion: 1 },
            },
            { new: true }
        );
        if (!consumedUser) {
            clearResetAuthCookie(res);
            return res.status(401).json({ success: false, message: 'Password reset authorization is expired or already used. Please verify OTP again' });
        }

        clearResetAuthCookie(res);
        res.status(200).json({ success: true, message: 'Password reset successfully. Please login with your new password' });
    } catch (error) {
        console.error('Reset password with OTP error:', error);
        res.status(500).json({ success: false, message: 'Failed to reset password' });
    }
};

export const submitContactMessage = async (req, res) => {
    try {
        const { name, email, subject, message } = req.body || {};

        if (!name || !email || !subject || !message) {
            return res.status(400).json({ success: false, message: 'All fields are required' });
        }

        if (!String(email).includes('@')) {
            return res.status(400).json({ success: false, message: 'Invalid email format' });
        }

        await Notice.create({
            subject: String(subject).trim(),
            message: `From: ${String(name).trim()} (${String(email).trim()})\n\n${String(message).trim()}`,
            scope: 'group',
            group: 'contact-us',
            recipientType: 'admin',
            recipientIds: ['admin'],
            totalRecipients: 1,
            sentCount: 1,
            failedCount: 0,
            createdBy: String(email).trim(),
        });

        return res.status(201).json({ success: true, message: 'Message sent successfully' });
    } catch (error) {
        console.error('Submit contact message error:', error);
        return res.status(500).json({ success: false, message: 'Failed to send message' });
    }
};
