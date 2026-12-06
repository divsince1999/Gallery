/* eslint-disable @typescript-eslint/no-require-imports */
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { harness } = require("./processing-loader.cjs");
function fixturePhotos(now = Date.now()) {
  const make = (name, status, attempts, age = 0, lease = null) => ({ id: name, fileName: `${name}.jpg`, status,
    processingAttempts: attempts, processingLeaseExpiresAt: lease === null ? null : new Date(now + lease).toISOString(),
    updatedAt: new Date(now - age).toISOString(), processingError: null });
  return [make("01_pending", "PENDING", 0), make("02_uploaded", "UPLOADED", 0), make("03_live", "PROCESSING", 1, 0, 300000),
    make("04_ready", "READY", 1), make("05_backoff", "FAILED", 1), make("06_auto_retry", "FAILED", 2, 120000),
    { ...make("07_exhausted", "FAILED", 3), processingError: "SDK secret-token-value https://credential:password@example.invalid" },
    make("08_interrupted", "PROCESSING", 4, 0, -10000), make("09_no_lease", "PROCESSING", 2), make("10_legacy_failure", "FAILED", 0, 10000)];
}
function renderUI(props = {}) {
  const h = harness({ react: React, "react/jsx-runtime": require("react/jsx-runtime"), "lucide-react": require("lucide-react"),
    "next/navigation": { useRouter: () => ({ refresh() {} }) },
    "./actions": { retryPhotoProcessing: async () => { throw new Error("No action in fixture render"); } },
  });
  const Component = h.load("src/app/dashboard/events/[id]/ProcessingDriver.tsx").default;
  return renderToStaticMarkup(React.createElement(Component, { eventId: "11111111-1111-4111-8111-111111111111", initialPhotos: fixturePhotos(), initialObservedAt: Date.now(), ...props }));
}
module.exports = { fixturePhotos, renderUI };
