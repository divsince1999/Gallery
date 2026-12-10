/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const { harness } = require("./processing-loader.cjs");

function findNode(tree, predicate) {
  if (Array.isArray(tree)) return tree.map((child) => findNode(child, predicate)).find(Boolean);
  if (!tree || typeof tree !== "object") return undefined;
  return predicate(tree) ? tree : findNode(tree.props?.children, predicate);
}

function uploadUI(component, { eventId, generateUploadUrl, verifyUpload }) {
  const slots = [], timers = new Map(), pendingEffects = [], cleanups = [];
  const puts = [], requests = [], events = [];
  const eventDetails = [], listeners = new Map();
  let cursor = 0, timerId = 0, onDrop;
  let now = Date.parse("2026-11-28T12:00:00Z");
  class FixtureDate extends Date { static now() { return now; } }
  class FixtureEvent {
    defaultPrevented = false;
    constructor(type, { detail, cancelable = false } = {}) {
      this.type = type;
      this.detail = detail;
      this.cancelable = cancelable;
    }
    preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
  }
  function dispatchEvent(event) {
    events.push(event.type);
    eventDetails.push(event);
    listeners.get(event.type)?.(event);
    return !event.defaultPrevented;
  }
  const react = {
    useState(initial) {
      const key = cursor++;
      if (!(key in slots)) slots[key] = initial;
      return [slots[key], (value) => { slots[key] = value; }];
    },
    useRef(initial) {
      const key = cursor++;
      if (!(key in slots)) slots[key] = { current: initial };
      return slots[key];
    },
    useEffect(effect) {
      const key = cursor++;
      if (!(key in slots)) {
        slots[key] = true;
        pendingEffects.push(effect);
      }
    },
    useCallback: (callback) => callback,
  };
  const jsx = (type, props) => ({ type, props });
  class MockXHR {
    upload = {};
    headers = {};
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(name, value) { this.headers[name] = value; }
    getResponseHeader(name) { return this.responseHeaders?.[name.toLowerCase()] ?? null; }
    send(body) {
      puts.push({ url: this.url, method: this.method, headers: this.headers, body });
      requests.push(this);
    }
    abort() { this.aborted = true; this.onabort?.(); }
  }
  const h = harness({
    react, "react/jsx-runtime": { jsx, jsxs: jsx }, "lucide-react": {},
    "react-dropzone": { useDropzone(options) {
      onDrop = options.onDrop;
      return { getRootProps: () => ({}), getInputProps: () => ({ type: "file" }) };
    } },
    "./actions": { generateUploadUrl, verifyUpload },
    "next/navigation": { useRouter: () => ({ refresh() {} }) },
  }, {}, {
    XMLHttpRequest: MockXHR,
    Date: FixtureDate,
    window: {
      addEventListener: (name, listener) => listeners.set(name, listener),
      removeEventListener: (name) => listeners.delete(name),
      dispatchEvent,
    },
    CustomEvent: FixtureEvent,
    setTimeout: (callback, delay) => { timers.set(++timerId, { callback, delay, due: now + delay }); return timerId; },
    clearTimeout: (id) => timers.delete(id),
  });
  const Component = h.load("src/app/dashboard/events/[id]/" + component + ".tsx").default;
  function render() {
    cursor = 0;
    const tree = Component({ eventId });
    while (pendingEffects.length) cleanups.push(pendingEffects.shift()());
    return tree;
  }

  render();
  return {
    puts, requests, events, eventDetails, timers, render,
    dispatch: (name, detail) => dispatchEvent(new FixtureEvent(name, { detail, cancelable: true })),
    text: () => JSON.stringify(render()),
    alert: () => findNode(render(), (node) => node.props.role === "alert")?.props.children,
    select(files, rejected = []) {
      if (component === "BulkUploader") onDrop(files, rejected);
      else findNode(render(), (node) => node.type === "input").props.onChange({ target: { files } });
    },
    button: () => findNode(render(), (node) => node.type === "button").props.onClick,
    click: () => findNode(render(), (node) => node.type === "button").props.onClick(),
    fire(delay) {
      const match = [...timers].find(([, timer]) => timer.delay === delay);
      assert.ok(match, "expected a timer with delay " + delay);
      const [id, timer] = match;
      timers.delete(id);
      now = Math.max(now, timer.due);
      timer.callback();
    },
    now: () => now,
    async advance(ms) {
      const target = now + ms;
      for (;;) {
        const match = [...timers].filter(([, timer]) => timer.due <= target).sort((a, b) => a[1].due - b[1].due)[0];
        if (!match) break;
        const [id, timer] = match;
        timers.delete(id);
        now = Math.max(now, timer.due);
        timer.callback();
        await new Promise((resolve) => setImmediate(resolve));
      }
      now = target;
    },
    unmount() { for (const cleanup of cleanups) cleanup?.(); },
  };
}

module.exports = { uploadUI };
