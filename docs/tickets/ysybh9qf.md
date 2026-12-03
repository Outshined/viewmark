title: Hub listens on every interface
state: pending review
type: bug
priority: high
parent: gmuhkxd7
depends:
reporter: claude
created: 2026-12-03T14:38:00.064Z

The hub listens on `0.0.0.0` (b18816a, 6916765) with no authentication. Anyone who can reach this machine can open the socket, register an existing directory as a repo, and read any file in it through `/raw`.

Found by the audit in gmuhkxd7.

The owner decided: listen on loopback only.

Acceptance: `start` and `viewmark serve` listen on `127.0.0.1`, the serve line prints `127.0.0.1:PORT`, and a request to another address of this machine is refused.

## Work done
- Reverted b18816a and 6916765. `start` listens on `127.0.0.1` again (`server.js`), `viewmark serve` prints `127.0.0.1:PORT`, the browser harness reads that line, and the README, ARCHITECTURE, and `cli.js` help no longer say `0.0.0.0`.
- Replaced the test "hub listens on every IPv4 interface" with "the hub listens on loopback only" in `test/server.test.js`. It checks the bound address, that `127.0.0.1` answers, and that a connection to this machine's other IPv4 address is refused.
- `node --test`: 833 pass. `browser/menu-close.browser.js` passes in Firefox, which starts its hub through the serve line.
- The live hub on port 8765 still runs the old code until it is restarted.
