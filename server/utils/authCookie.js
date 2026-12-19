const AUTH_COOKIE_NAME = "auth_token";
const RESET_AUTH_COOKIE_NAME = "password_reset_authorization";

const isSecureDeployment = process.env.NODE_ENV === "production" || process.env.RENDER === "true" || process.env.AUTH_COOKIE_SECURE === "true";

const getAuthCookieOptions = () => ({
  httpOnly: true,
  secure: isSecureDeployment,
  sameSite: isSecureDeployment ? "none" : "lax",
  path: "/",
  maxAge: 24 * 60 * 60 * 1000,
});


export const setAuthCookie = (res, token) => {
  res.cookie(AUTH_COOKIE_NAME, token, getAuthCookieOptions());
};

export const clearAuthCookie = (res) => {
  res.clearCookie(AUTH_COOKIE_NAME, getAuthCookieOptions());
};

const getResetCookieOptions = () => ({
  httpOnly: true,
  secure: isSecureDeployment,
  sameSite: isSecureDeployment ? "none" : "lax",
  path: "/api/user/forgot-password",
  maxAge: 10 * 60 * 1000,
});

export const setResetAuthCookie = (res, value) => {
  res.cookie(RESET_AUTH_COOKIE_NAME, value, getResetCookieOptions());
};

export const clearResetAuthCookie = (res) => {
  res.clearCookie(RESET_AUTH_COOKIE_NAME, getResetCookieOptions());
};

export { AUTH_COOKIE_NAME, RESET_AUTH_COOKIE_NAME };
