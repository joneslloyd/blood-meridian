# Security

## Report a vulnerability

To report a vulnerability, use GitHub's private reporting: open the
repository's **Security** tab and choose **Report a vulnerability**. Do not open
a public issue for it.

If the problem is in Meridian's own behaviour rather than in this port, report
it to [Meridian](https://github.com/rynfar/meridian) as well, since Blood
Meridian copies that behaviour on purpose.

## What to know before you rely on it

Blood Meridian is pre-alpha, and so is Blood. The points below are where that
matters.

### Blood's cryptography is unaudited

Blood's own documentation says its `std.crypto` and TLS packages are unaudited
and not for production use. Blood Meridian uses `std.crypto` for two things:

* **HMAC-SHA256** to verify the priority-attestation tokens that the OpenCode
  plugin and the Pi extension send (`adapter_attestation.blood`). These tokens
  only decide which profile a request routes to, and they never leave your
  machine.
* **SHA-256** to fingerprint conversations, name lock files, and hash plugin
  files (`messages_js.blood` and elsewhere). None of these protect a secret.

Blood Meridian does not use TLS for its own traffic. It serves loopback only,
and the `claude` CLI it starts makes the outbound HTTPS calls.

### It calls libc directly

The package declares FFI and uses `std.os.Libc`, because Meridian's on-disk
lock protocol needs operations that Blood's `std.sys` does not offer: hard
links for lock publication, and `fsync` (`F_FULLFSYNC` on macOS) for durable
writes. Without them, Blood Meridian could not share `sessions.json` and its
lock files safely with a running Meridian.

### It runs two system programs

To tell whether the process that owns a lock is still alive, Blood Meridian
runs `/bin/ps` and `/bin/kill -0`, as Meridian does. Their arguments are only
process numbers, never text from a request.
