export const ACCOUNT_PASSWORD_MIN = 12;
export const ACCOUNT_PASSWORD_MAX_BYTES = 72;
export const ACCOUNT_PASSWORD_COST = 12;
export const ACCOUNT_PASSWORD_HELP = "Use at least 12 characters and no more than 72 UTF-8 bytes.";

export function fitsBcrypt(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= ACCOUNT_PASSWORD_MAX_BYTES &&
    Buffer.byteLength(value, "utf8") <= ACCOUNT_PASSWORD_MAX_BYTES && value.isWellFormed() && !/[\u0000-\u001f\u007f]/.test(value);
}

export function validNewAccountPassword(value: unknown): value is string {
  return fitsBcrypt(value) && [...value.trim()].length >= ACCOUNT_PASSWORD_MIN;
}
