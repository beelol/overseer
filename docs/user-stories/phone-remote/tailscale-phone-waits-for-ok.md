# As the owner, I allow my phone's Tailscale address on the Mac before it can connect from outside my Wi-Fi.

**Steps:**
1. The phone tries to connect over Tailscale.
2. On the Mac, open Phone Access and choose Allow this address for the phone's address (for example 100.64.0.2). Then pair as usual.

**Expected:**
- Before I allow it, the phone is refused and the Mac shows one request with an Allow button.
- Allow adds exactly that address. Pairing still needs my Pair.
- The allowed address survives a restart.

**Covered by:** Partly — the address is faked and phone access is turned on through the daemon. What the phone shows while refused is not checked. A real Tailscale network is the owner's check. `test/ui/scenario-phone-tailnet-approval.js`; `daemon/tests/gateway.rs::ac116_peers_outside_the_local_network_are_refused`.
