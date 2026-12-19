import express from "express";
import multer from "multer";
import auth from "../middlewares/auth.js";
import adminAuth from "../middlewares/adminAuth.js";
import {
  adminDeleteReview, createReview, deleteReview, getAllReviews, getMyReviews,
  getProductReviews, updateReview,
} from "../controllers/reviewController.js";

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 4, fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => callback(null, file.mimetype.startsWith("image/")),
});
const reviewRouter = express.Router();

reviewRouter.get("/mine", auth, getMyReviews);
reviewRouter.get("/admin/all", adminAuth, getAllReviews);
reviewRouter.delete("/admin/:reviewId", adminAuth, adminDeleteReview);
reviewRouter.get("/:productId", getProductReviews);
reviewRouter.post("/:productId", auth, imageUpload.fields([{ name: "images", maxCount: 4 }]), createReview);
reviewRouter.put("/:reviewId", auth, imageUpload.fields([{ name: "images", maxCount: 4 }]), updateReview);
reviewRouter.delete("/:reviewId", auth, deleteReview);

export default reviewRouter;
