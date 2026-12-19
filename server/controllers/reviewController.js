import mongoose from "mongoose";
import Review from "../models/reviewModel.js";
import Product from "../models/productModel.js";
import Order from "../models/orderModel.js";
import { v2 as cloudinary } from "cloudinary";

const MAX_IMAGES = 4;

const isValidId = (value) => mongoose.Types.ObjectId.isValid(value);
const cleanText = (value, max) => String(value ?? "").replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, max);

const uploadReviewImages = async (files = []) => {
  const urls = [];
  for (const file of files.slice(0, MAX_IMAGES)) {
    if (!file?.mimetype?.startsWith("image/")) continue;
    const result = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        { folder: "reviews", resource_type: "image" },
        (error, uploadResult) => error ? reject(error) : resolve(uploadResult),
      );
      stream.end(file.buffer);
    });
    urls.push(result.secure_url);
  }
  return urls;
};

const hasDeliveredPurchase = async (userId, productId) => Boolean(await Order.exists({
  user: userId,
  status: "Delivered",
  isDeleted: { $ne: true },
  "items.productId": productId,
}));

const getSummary = async (productId) => {
  const [summary] = await Review.aggregate([
    { $match: { product: new mongoose.Types.ObjectId(productId) } },
    { $group: {
      _id: null,
      totalReviews: { $sum: 1 },
      averageRating: { $avg: "$rating" },
      distribution: { $push: "$rating" },
    } },
  ]);
  const distribution = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  for (const rating of summary?.distribution || []) distribution[rating] += 1;
  return {
    totalReviews: summary?.totalReviews || 0,
    averageRating: summary ? Number(summary.averageRating.toFixed(1)) : 0,
    distribution,
  };
};

const populateReview = (query) => query.populate("user", "name image").populate("product", "name images");

export const getProductReviews = async (req, res) => {
  try {
    const { productId } = req.params;
    if (!isValidId(productId)) return res.status(400).json({ success: false, message: "Invalid product" });
    if (!await Product.exists({ _id: productId, isActive: { $ne: false } })) {
      return res.status(404).json({ success: false, message: "Product not found" });
    }
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(20, Math.max(1, Number.parseInt(req.query.limit, 10) || 5));
    const sort = req.query.sort === "highest" ? { rating: -1, createdAt: -1 }
      : req.query.sort === "lowest" ? { rating: 1, createdAt: -1 } : { createdAt: -1 };
    const query = { product: productId };
    const [reviews, totalReviews, summary] = await Promise.all([
      populateReview(Review.find(query).sort(sort).skip((page - 1) * limit).limit(limit).lean()),
      Review.countDocuments(query),
      getSummary(productId),
    ]);
    return res.json({ success: true, reviews, summary, pagination: { page, limit, totalReviews, totalPages: Math.ceil(totalReviews / limit) } });
  } catch (error) {
    console.error("Get reviews error:", error);
    return res.status(500).json({ success: false, message: "Failed to load reviews" });
  }
};

export const createReview = async (req, res) => {
  try {
    const { productId } = req.params;
    const userId = req.user?._id;
    const rating = Number(req.body.rating);
    const comment = cleanText(req.body.comment, 2000);
    const title = cleanText(req.body.title, 120);
    if (!isValidId(productId) || !userId) return res.status(400).json({ success: false, message: "Invalid review request" });
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) return res.status(400).json({ success: false, message: "Rating must be a whole number from 1 to 5" });
    if (comment.length < 5) return res.status(400).json({ success: false, message: "Review comment must be at least 5 characters" });
    if (!await Product.exists({ _id: productId, isActive: { $ne: false } })) return res.status(404).json({ success: false, message: "Product not found" });
    if (await Review.exists({ product: productId, user: userId })) return res.status(409).json({ success: false, message: "You have already reviewed this product" });
    const images = await uploadReviewImages(req.files?.images || []);
    const review = await Review.create({ product: productId, user: userId, rating, title, comment, images, verifiedPurchase: await hasDeliveredPurchase(userId, productId) });
    return res.status(201).json({ success: true, message: "Review submitted", review: await populateReview(Review.findById(review._id)).lean(), summary: await getSummary(productId) });
  } catch (error) {
    if (error?.code === 11000) return res.status(409).json({ success: false, message: "You have already reviewed this product" });
    console.error("Create review error:", error);
    return res.status(500).json({ success: false, message: "Failed to submit review" });
  }
};

export const updateReview = async (req, res) => {
  try {
    const { reviewId } = req.params;
    const userId = req.user?._id;
    if (!isValidId(reviewId)) return res.status(400).json({ success: false, message: "Invalid review" });
    const review = await Review.findOne({ _id: reviewId, user: userId });
    if (!review) return res.status(404).json({ success: false, message: "Review not found" });
    if (req.body.rating !== undefined) {
      const rating = Number(req.body.rating);
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) return res.status(400).json({ success: false, message: "Rating must be a whole number from 1 to 5" });
      review.rating = rating;
    }
    if (req.body.title !== undefined) review.title = cleanText(req.body.title, 120);
    if (req.body.comment !== undefined) {
      const comment = cleanText(req.body.comment, 2000);
      if (comment.length < 5) return res.status(400).json({ success: false, message: "Review comment must be at least 5 characters" });
      review.comment = comment;
    }
    const newImages = await uploadReviewImages(req.files?.images || []);
    if (newImages.length) review.images = newImages;
    review.verifiedPurchase = await hasDeliveredPurchase(userId, review.product);
    await review.save();
    return res.json({ success: true, message: "Review updated", review: await populateReview(Review.findById(review._id)).lean(), summary: await getSummary(review.product) });
  } catch (error) {
    console.error("Update review error:", error);
    return res.status(500).json({ success: false, message: "Failed to update review" });
  }
};

export const deleteReview = async (req, res) => {
  try {
    const review = await Review.findOneAndDelete({ _id: req.params.reviewId, user: req.user?._id });
    if (!review) return res.status(404).json({ success: false, message: "Review not found" });
    return res.json({ success: true, message: "Review deleted", summary: await getSummary(review.product) });
  } catch (error) { return res.status(500).json({ success: false, message: "Failed to delete review" }); }
};

export const getMyReviews = async (req, res) => {
  try { return res.json({ success: true, reviews: await populateReview(Review.find({ user: req.user?._id }).sort({ createdAt: -1 }).lean()) }); }
  catch { return res.status(500).json({ success: false, message: "Failed to load your reviews" }); }
};

export const getAllReviews = async (req, res) => {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const [reviews, totalReviews] = await Promise.all([
      populateReview(Review.find({}).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean()),
      Review.countDocuments(),
    ]);
    return res.json({ success: true, reviews, pagination: { page, limit, totalReviews, totalPages: Math.ceil(totalReviews / limit) } });
  } catch { return res.status(500).json({ success: false, message: "Failed to load reviews" }); }
};

export const adminDeleteReview = async (req, res) => {
  try {
    const review = await Review.findByIdAndDelete(req.params.reviewId);
    if (!review) return res.status(404).json({ success: false, message: "Review not found" });
    return res.json({ success: true, message: "Review removed by admin" });
  } catch { return res.status(500).json({ success: false, message: "Failed to remove review" }); }
};
