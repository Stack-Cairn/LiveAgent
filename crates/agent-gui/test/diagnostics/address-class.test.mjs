// The address class in the summary is read from the host name literal only: no
// DNS lookup, so the result is the same on every machine.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const { loadModule } = createTsModuleLoader();
const { classifyEndpointAddress } = loadModule("@liveagent/ui/lib/diagnostics/addressClass.ts");

const CASES = {
  loopback: [
    "http://localhost:11434/v1",
    "http://LOCALHOST/v1",
    "http://api.localhost:8080",
    "http://127.0.0.1:18080/v1",
    "http://127.8.9.10",
    "http://[::1]:8080/v1",
    "localhost:8080/v1",
    "http://[::ffff:127.0.0.1]:8080",
  ],
  private: [
    "http://10.0.0.5:8000/v1",
    "http://172.16.0.1",
    "http://172.31.255.254:8080",
    "https://192.168.1.20:8443/v1/chat/completions",
    "192.168.1.20:8000",
    "http://169.254.10.10",
    "http://[fe80::1]:8080",
    "http://[fd12:3456:789a::1]/v1",
    "http://[fc00::1]",
    "http://[::ffff:192.168.1.20]:8080",
    "http://nas.local:8080/v1",
    "http://ollama.lan/v1",
    "http://NAS.LOCAL./v1",
  ],
  public: [
    "https://api.example.test/v1",
    "https://user:secret@api.example.test/v1?key=abc",
    "http://8.8.8.8",
    "http://172.32.0.1",
    "http://172.15.0.1",
    "http://192.169.1.1",
    "http://[2001:4860:4860::8888]",
    "https://local.example.test",
  ],
  unknown: ["", "   ", "http://", "http://nas:8080/v1", "http://0.0.0.0:8080", "not a url at all"],
};

for (const [expected, endpoints] of Object.entries(CASES)) {
  test(`${expected} endpoints`, () => {
    for (const endpoint of endpoints) {
      assert.equal(classifyEndpointAddress(endpoint), expected, endpoint);
    }
  });
}
