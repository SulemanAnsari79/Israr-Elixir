import api from "./Api.js";

const ReviewService = {
  list: async (productId, params = {}) => (await api.get(`/api/reviews/${productId}`, { params })).data,
  mine: async () => (await api.get("/api/reviews/mine")).data,
  create: async (productId, payload) => (await api.post(`/api/reviews/${productId}`, toFormData(payload))).data,
  update: async (reviewId, payload) => (await api.put(`/api/reviews/${reviewId}`, toFormData(payload))).data,
  remove: async (reviewId) => (await api.delete(`/api/reviews/${reviewId}`)).data,
  adminList: async (params = {}) => (await api.get("/api/reviews/admin/all", { params })).data,
  adminRemove: async (reviewId) => (await api.delete(`/api/reviews/admin/${reviewId}`)).data,
};

function toFormData(payload) {
  const formData = new FormData();
  formData.append("rating", String(payload.rating));
  formData.append("title", payload.title || "");
  formData.append("comment", payload.comment || "");
  (payload.images || []).forEach((image) => formData.append("images", image));
  return formData;
}

export default ReviewService;
