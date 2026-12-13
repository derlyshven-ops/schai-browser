'use strict';

const fs = require('fs');
const path = require('path');
const { X509Certificate } = require('crypto');

// Pin the official Russian Trusted Root CA, not merely a certificate name.
// Source: https://www.gosuslugi.ru/crt
const RUSSIAN_ROOT_SHA256 =
  'D2:6D:2D:02:31:B7:C3:9F:92:CC:73:85:12:BA:54:10:35:19:E4:40:5D:68:B5:BD:70:3E:97:88:CA:8E:CF:31';
const CERT_AUTHORITY_INVALID = -202;
const USE_CHROMIUM_RESULT = -3;

/** @type {null | { root: X509Certificate, intermediate: X509Certificate, intermediates: X509Certificate[] }} */
let cachedRussianCa = null;
let cachedRussianCaError = '';

function certificateCandidates(name) {
  const list = [
    path.join(__dirname, '../resources/certificates', name),
    path.join(__dirname, '../../resources/certificates', name),
  ];
  try {
    if (process.resourcesPath) {
      list.push(path.join(process.resourcesPath, 'certificates', name));
      list.push(
        path.join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'certificates', name)
      );
    }
  } catch (_) {
    /* ignore */
  }
  return list;
}

function readCertificateBytes(name) {
  const errors = [];
  for (const file of certificateCandidates(name)) {
    try {
      if (!fs.existsSync(file)) continue;
      const buf = fs.readFileSync(file);
      if (!buf || !buf.length) {
        errors.push(`${file}: empty`);
        continue;
      }
      return buf;
    } catch (err) {
      errors.push(`${file}: ${err.message || err}`);
    }
  }
  throw new Error(
    `Certificate «${name}» not found/readable${errors.length ? ` (${errors[0]})` : ''}`
  );
}

function loadCertificate(name) {
  return new X509Certificate(readCertificateBytes(name));
}

function loadRussianCaBundle() {
  if (cachedRussianCa) return cachedRussianCa;
  if (cachedRussianCaError) throw new Error(cachedRussianCaError);
  try {
    const root = loadCertificate('russian_trusted_root_ca.cer');
    const intermediate = loadCertificate('russian_trusted_sub_ca.cer');
    if (root.fingerprint256 !== RUSSIAN_ROOT_SHA256) {
      throw new Error('Russian Trusted Root CA fingerprint mismatch');
    }
    // Both issuers have the same subject but different signing keys. Some
    // sites only send their leaf. Source: nuc-cdp.digital.gov.ru/cdp/subca_ssl_rsa2024.crt
    const current = loadCertificate('russian_trusted_sub_ca_2024.cer');
    if (current.fingerprint256 !==
        '21:55:78:50:36:C9:00:DB:B5:F1:BB:2A:15:69:C8:0C:55:59:5B:D6:BF:94:86:7A:29:BB:DD:BC:7D:88:A3:F2' ||
        !isSignedBy(current, root)) {
      throw new Error('Russian Trusted Sub CA 2024 verification failed');
    }
    cachedRussianCa = { root, intermediate, intermediates: [current, intermediate] };
    return cachedRussianCa;
  } catch (err) {
    cachedRussianCaError = err.message || String(err);
    throw err;
  }
}

function toX509(certificate) {
  if (!certificate) return null;
  const data = certificate.data || certificate.raw;
  if (!data) return null;
  try {
    return new X509Certificate(data);
  } catch {
    return null;
  }
}

function isCurrentlyValid(certificate, now = Date.now()) {
  return (
    Number.isFinite(Date.parse(certificate.validFrom)) &&
    Number.isFinite(Date.parse(certificate.validTo)) &&
    Date.parse(certificate.validFrom) <= now &&
    now <= Date.parse(certificate.validTo)
  );
}

function certificateKey(certificate) {
  return certificate.fingerprint256 || certificate.raw.toString('base64');
}

function issuerCandidates(electronCertificate) {
  const result = [];
  const seen = new Set();
  let current = electronCertificate?.issuerCert;
  while (current) {
    const parsed = toX509(current);
    if (!parsed) break;
    const key = certificateKey(parsed);
    if (seen.has(key)) break;
    seen.add(key);
    result.push(parsed);
    current = current.issuerCert;
  }
  return result;
}

function isSignedBy(child, issuer) {
  try {
    return child.issuer === issuer.subject && issuer.ca && child.verify(issuer.publicKey);
  } catch {
    return false;
  }
}

function chainsToPinnedRoot(leaf, presentedIssuers, trustedIntermediate, trustedRoot) {
  if (!leaf || trustedRoot.fingerprint256 !== RUSSIAN_ROOT_SHA256) return false;
  if (!trustedRoot.ca || !trustedRoot.verify(trustedRoot.publicKey)) return false;

  const bundled = Array.isArray(trustedIntermediate) ? trustedIntermediate : [trustedIntermediate];
  const candidates = [...bundled, ...presentedIssuers, trustedRoot].filter(Boolean);
  const visited = new Set();
  let current = leaf;

  for (let depth = 0; depth < 8; depth += 1) {
    if (!isCurrentlyValid(current)) return false;
    if (current.fingerprint256 === RUSSIAN_ROOT_SHA256) return true;

    const issuer = candidates.find((candidate) => {
      const key = certificateKey(candidate);
      return !visited.has(key) && isCurrentlyValid(candidate) && isSignedBy(current, candidate);
    });
    if (!issuer) return false;
    visited.add(certificateKey(issuer));
    current = issuer;
  }
  return false;
}

/**
 * Install Russian Trusted CA helper for a session.
 * Never throws — Mask / normal tabs must still open if cert files are missing.
 * @returns {boolean} whether the verify proc was installed
 */
function installRussianTrustedCa(ses, { onSecurityEvent } = {}) {
  let bundle;
  try {
    bundle = loadRussianCaBundle();
  } catch (err) {
    try {
      onSecurityEvent?.(
        `НУЦ Минцифры не загружен: ${err.message || err}. Сайты с обычными сертификатами работают.`
      );
    } catch (_) {
      /* ignore */
    }
    return false;
  }

  const trustedRoot = bundle.root;
  const trustedIntermediates = bundle.intermediates;

  try {
    ses.setCertificateVerifyProc((request, callback) => {
      // Preserve Chromium's verdict for every normal certificate and every
      // failure other than an unknown issuer.
      if (request.errorCode === 0) {
        callback(USE_CHROMIUM_RESULT);
        return;
      }
      if (request.errorCode !== CERT_AUTHORITY_INVALID) {
        callback(USE_CHROMIUM_RESULT);
        return;
      }

      const leaf = toX509(request.certificate);
      const hostMatches = (() => {
        try {
          return !!leaf?.checkHost(request.hostname);
        } catch {
          return false;
        }
      })();
      const trusted =
        hostMatches && !leaf.ca &&
        (!leaf.keyUsage || leaf.keyUsage.includes('1.3.6.1.5.5.7.3.1')) &&
        chainsToPinnedRoot(
          leaf,
          issuerCandidates(request.certificate),
          trustedIntermediates,
          trustedRoot
        );

      if (trusted) {
        try {
          onSecurityEvent?.(`Сертификат НУЦ Минцифры подтверждён: ${request.hostname}`);
        } catch (_) {
          /* ignore */
        }
        callback(0);
        return;
      }
      callback(USE_CHROMIUM_RESULT);
    });
  } catch (err) {
    try {
      onSecurityEvent?.(`НУЦ Минцифры: не удалось установить проверку (${err.message || err})`);
    } catch (_) {
      /* ignore */
    }
    return false;
  }
  return true;
}

module.exports = {
  loadRussianCaBundle,
  installRussianTrustedCa,
  chainsToPinnedRoot,
  RUSSIAN_ROOT_SHA256,
  loadCertificate,
};
