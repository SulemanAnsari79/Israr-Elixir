const getConfiguredVersion = (value, fallback) => {
  const version = String(value || '').trim();
  return version || fallback;
};

export const CURRENT_TERMS_VERSION = getConfiguredVersion(process.env.TERMS_VERSION, '1.0');
export const CURRENT_PRIVACY_VERSION = getConfiguredVersion(process.env.PRIVACY_POLICY_VERSION, '1.0');

export const getCurrentPolicyConsent = () => ({
  termsVersion: CURRENT_TERMS_VERSION,
  privacyVersion: CURRENT_PRIVACY_VERSION,
});
