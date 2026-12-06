/* eslint-disable @typescript-eslint/no-require-imports */
// Test-child safety net. Suites may replace this with command-recording doubles.
const { S3Client } = require("@aws-sdk/client-s3");
S3Client.prototype.send = async function () {
  throw new Error("Live storage requests are disabled in development DB integration tests");
};
