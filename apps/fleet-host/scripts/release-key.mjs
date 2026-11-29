#!/usr/bin/env node
//-- Makes the fleet-host release key (ECDSA P-256), once. Prints the private key: store it as the GitHub Actions
//-- secret FLEET_HOST_SIGNING_KEY (both environments) and keep a copy offline. The public key goes into
//-- install.sh / install.ps1 when a release is packaged (scripts/package-release.mjs), so nothing else to do.
//--
//--   node scripts/release-key.mjs > release-key.pem
import { generateKeyPairSync } from "node:crypto";

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });

process.stdout.write(privateKey.export({ type: "pkcs8", format: "pem" }).toString());
process.stderr.write(`public key (for reference):\n${publicKey.export({ type: "spki", format: "pem" })}`);
