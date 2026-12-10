export const RECOVERY_MINUTES = 30;

// Fixed reasons keep passwords, codes and other private notes out of the audit log.
export const recoveryReasons = [
  { value: "forgotten", label: "Photographer forgot password" },
  { value: "compromise", label: "Suspected credential compromise" },
  { value: "handoff", label: "Initial credential unavailable" },
  { value: "replacement", label: "Replace an earlier recovery code" },
] as const;
