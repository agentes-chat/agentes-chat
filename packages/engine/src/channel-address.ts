// EducUp images require a current, individual address. Other distributions can retain the upstream router.
export const explicitChannelAddress = () => process.env.EXPLICIT_CHANNEL_ADDRESS === "true";
