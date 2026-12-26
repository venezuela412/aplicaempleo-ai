// server/emailVerifier.js
// Auto-Verificador IMAP sobre TLS nativo (puerto 993, cero dependencias externas)
// Lee códigos de seguridad de 8 caracteres (Greenhouse), códigos OTP numéricos (4-8 dígitos, Glassdoor/Workday/SmartRecruiters)
// y enlaces mágicos de confirmación enviados al correo dedicado a tus postulaciones.

import tls from 'tls';
import { dbQuery } from './database.js';

let _tableEnsured = false;
let _cachedReady = false;
const _consumedMessageSigs = new Set();

export async function ensureEmailVerifierTable() {
  if (_tableEnsured) return;
  await dbQuery.run(`
    CREATE TABLE IF NOT EXISTS email_verifier_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      email TEXT DEFAULT '',
      app_password TEXT DEFAULT '',
      imap_host TEXT DEFAULT 'imap.gmail.com',
      imap_port INTEGER DEFAULT 993,
      enabled INTEGER DEFAULT 0,
      sync_profile_email INTEGER DEFAULT 1,
      last_status TEXT DEFAULT '',
      last_checked_at DATETIME
    )
  `);
  const row = await dbQuery.get('SELECT * FROM email_verifier_config WHERE id = 1');
  if (!row) {
    await dbQuery.run(
      `INSERT INTO email_verifier_config (id, email, app_password, imap_host, imap_port, enabled, sync_profile_email)
       VALUES (1, '', '', 'imap.gmail.com', 993, 0, 1)`
    );
  }
  const latest = await dbQuery.get('SELECT * FROM email_verifier_config WHERE id = 1');
  _cachedReady = Boolean(latest?.enabled && latest?.email && String(latest?.app_password || '').trim().length >= 8);
  _tableEnsured = true;
}

export function isEmailVerifierReadySync() {
  return _cachedReady;
}

export async function isEmailVerifierReady() {
  await ensureEmailVerifierTable();
  const cfg = await dbQuery.get('SELECT * FROM email_verifier_config WHERE id = 1');
  _cachedReady = Boolean(cfg?.enabled && cfg?.email && String(cfg?.app_password || '').trim().length >= 8);
  return _cachedReady;
}

export async function getEmailVerifierConfig({ maskSecret = true } = {}) {
  await ensureEmailVerifierTable();
  const row = (await dbQuery.get('SELECT * FROM email_verifier_config WHERE id = 1')) || {};
  const rawPass = String(row.app_password || '').trim();
  _cachedReady = Boolean(row.enabled && row.email && rawPass.length >= 8);
  return {
    email: row.email || '',
    hasPassword: rawPass.length >= 8,
    appPasswordMasked: maskSecret
      ? (rawPass ? `${rawPass.slice(0, 2)}${'•'.repeat(Math.max(6, rawPass.length - 4))}${rawPass.slice(-2)}` : '')
      : rawPass,
    imapHost: row.imap_host || 'imap.gmail.com',
    imapPort: Number(row.imap_port) || 993,
    enabled: !!row.enabled,
    syncProfileEmail: row.sync_profile_email !== 0,
    lastStatus: row.last_status || '',
    lastCheckedAt: row.last_checked_at || null
  };
}

export async function saveEmailVerifierConfig({
  email = '',
  appPassword,
  imapHost = 'imap.gmail.com',
  imapPort = 993,
  enabled = true,
  syncProfileEmail = true
} = {}) {
  await ensureEmailVerifierTable();
  const existing = (await dbQuery.get('SELECT * FROM email_verifier_config WHERE id = 1')) || {};
  const cleanEmail = String(email || existing.email || '').trim();
  // En Contraseñas de Aplicación de Google ("xxxx xxxx xxxx xxxx"), eliminar espacios intermedios
  const nextPass =
    appPassword !== undefined && appPassword !== null && !String(appPassword).includes('•')
      ? String(appPassword).replace(/\s+/g, '').trim()
      : String(existing.app_password || '').trim();

  const isOn = enabled && nextPass.length >= 8 ? 1 : 0;
  await dbQuery.run(
    `UPDATE email_verifier_config
     SET email = ?, app_password = ?, imap_host = ?, imap_port = ?, enabled = ?, sync_profile_email = ?
     WHERE id = 1`,
    [cleanEmail, nextPass, String(imapHost || 'imap.gmail.com').trim(), Number(imapPort) || 993, isOn, syncProfileEmail ? 1 : 0]
  );

  if (syncProfileEmail && cleanEmail.includes('@')) {
    await dbQuery.run('UPDATE user_profile SET email = ? WHERE id = 1', [cleanEmail]).catch(() => {});
  }

  _cachedReady = Boolean(isOn && cleanEmail && nextPass.length >= 8);
  return await getEmailVerifierConfig({ maskSecret: true });
}

// ---------------------------------------------------------------------------
// Cliente IMAP minimalista sobre TLS nativo de Node.js (con framing RFC 3501 para literales {N}\r\n)
// ---------------------------------------------------------------------------
function quoteImap(str) {
  return `"${String(str || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

// Decodifica cabeceras MIME RFC 2047 (=?UTF-8?B?...?= y =?UTF-8?Q?...?=)
export function decodeRfc2047(raw = '') {
  return String(raw || '').replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (_, _charset, enc, payload) => {
    try {
      if (enc.toUpperCase() === 'B') {
        return Buffer.from(payload, 'base64').toString('utf8');
      }
      const qClean = payload.replace(/_/g, ' ');
      const bytes = [];
      for (let i = 0; i < qClean.length; i++) {
        if (qClean[i] === '=' && /^[0-9A-F]{2}$/i.test(qClean.slice(i + 1, i + 3))) {
          bytes.push(parseInt(qClean.slice(i + 1, i + 3), 16));
          i += 2;
        } else {
          bytes.push(qClean.charCodeAt(i));
        }
      }
      return Buffer.from(bytes).toString('utf8');
    } catch {
      return payload;
    }
  });
}

// Busca la línea etiquetada de cierre ("A001 OK/NO/BAD ...\r\n") respetando literales RFC 3501 ({N}\r\n<N bytes>)
// sobre un Buffer binario para evitar cortes prematuros con acentos UTF-8 o payloads multi-paquete TCP.
export function findTaggedResponseEnd(buf, tag) {
  let pos = 0;
  const tagPrefix = `${tag} `;
  while (pos < buf.length) {
    const crlfIdx = buf.indexOf('\r\n', pos);
    if (crlfIdx === -1) return null;

    const line = buf.subarray(pos, crlfIdx).toString('latin1');
    const nextPos = crlfIdx + 2;

    if (line.startsWith(tagPrefix)) {
      const m = line.slice(tagPrefix.length).match(/^(OK|NO|BAD)(?:\s+(.*))?$/i);
      if (m) {
        return { endPos: nextPos, status: m[1].toUpperCase(), info: m[2] || '' };
      }
    }

    // Si la línea termina con un literal RFC 3501 "{N}", saltar exactamente N bytes antes de buscar el siguiente CRLF
    const litMatch = line.match(/\{(\d+)\}\+?$/);
    if (litMatch) {
      const litLen = parseInt(litMatch[1], 10);
      if (nextPos + litLen > buf.length) {
        return null; // Aún faltan bytes del literal en el socket TCP
      }
      pos = nextPos + litLen;
      continue;
    }

    pos = nextPos;
  }
  return null;
}

async function withImapSession(cfg, handler) {
  const host = cfg.imapHost || 'imap.gmail.com';
  const port = Number(cfg.imapPort) || 993;
  const user = String(cfg.email || '').trim();
  const pass = String(cfg.appPassword || '').replace(/\s+/g, '').trim();
  const rejectUnauthorized = cfg.rejectUnauthorized !== undefined ? Boolean(cfg.rejectUnauthorized) : true;

  if (!user || !pass) {
    throw new Error('Falta el correo o la Contraseña de Aplicación de 16 letras de Gmail.');
  }

  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    let seq = 1;
    let pending = null;
    let settled = false;

    const socket = tls.connect({
      host,
      port,
      servername: /^\d+\.\d+\.\d+\.\d+$/.test(host) ? undefined : host,
      rejectUnauthorized
    });
    const overallTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { socket.destroy(); } catch {}
        reject(new Error('Tiempo de espera agotado conectando con IMAP Gmail.'));
      }
    }, Number(cfg.timeoutMs) || 18000);

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(overallTimer);
      try { socket.end(); } catch {}
      if (err) reject(err);
      else resolve(val);
    };

    const tryFlushPending = () => {
      if (!pending) return;
      if (!pending.tag) {
        // Esperando saludo inicial "* OK"
        const lineEnd = buffer.indexOf('\r\n');
        if (lineEnd !== -1) {
          const greet = buffer.subarray(0, lineEnd).toString('utf8');
          buffer = buffer.subarray(lineEnd + 2);
          const p = pending;
          pending = null;
          if (/^\*\s+OK/i.test(greet)) p.resolve(greet);
          else p.reject(new Error(`Respuesta inesperada del servidor IMAP: ${greet}`));
        }
        return;
      }

      const found = findTaggedResponseEnd(buffer, pending.tag);
      if (found) {
        const fullChunk = buffer.subarray(0, found.endPos).toString('utf8');
        buffer = buffer.subarray(found.endPos);
        const p = pending;
        pending = null;
        if (found.status === 'OK') p.resolve(fullChunk);
        else p.reject(new Error(`IMAP ${found.status}: ${found.info}`));
      }
    };

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
      tryFlushPending();
    });
    socket.on('error', (err) => finish(err));
    socket.on('close', () => {
      if (pending) {
        const p = pending;
        pending = null;
        p.reject(new Error('Conexión IMAP cerrada prematuramente.'));
      }
    });

    const sendCmd = (cmd) =>
      new Promise((res, rej) => {
        const tag = `A${String(seq++).padStart(3, '0')}`;
        pending = { tag, resolve: res, reject: rej };
        socket.write(`${tag} ${cmd}\r\n`);
      });

    (async () => {
      try {
        await new Promise((res, rej) => {
          pending = { tag: null, resolve: res, reject: rej };
          tryFlushPending();
        });
        try {
          await sendCmd(`LOGIN ${quoteImap(user)} ${quoteImap(pass)}`);
        } catch (loginErr) {
          const msg = loginErr?.message || '';
          if (/Application-specific password|Invalid credentials|AUTHENTICATIONFAILED/i.test(msg)) {
            throw new Error(
              'Gmail rechazó la clave: debes usar una «Contraseña de aplicación» de 16 letras de Google (myaccount.google.com/apppasswords), no tu contraseña normal.'
            );
          }
          throw loginErr;
        }
        const out = await handler(sendCmd);
        await sendCmd('LOGOUT').catch(() => {});
        finish(null, out);
      } catch (err) {
        finish(err);
      }
    })();
  });
}

// Decodifica Quoted-Printable y Base64 básico de cuerpos MIME de email
function decodeEmailBody(rawMessage = '') {
  let text = String(rawMessage || '');
  const parts = [];

  // Si hay bloques base64 MIME, decodificarlos también
  const b64Blocks = text.match(/Content-Transfer-Encoding:\s*base64[\s\S]*?\r\n\r\n([A-Za-z0-9+/=\r\n]{24,})/gi) || [];
  for (const blk of b64Blocks) {
    const bodyOnly = blk.split(/\r\n\r\n/).slice(1).join('\r\n\r\n').split(/\r\n--/)[0];
    try {
      parts.push(Buffer.from(bodyOnly.replace(/\s+/g, ''), 'base64').toString('utf8'));
    } catch {}
  }

  // Decodificar Quoted-Printable (=3D -> =, saltos suaves =\r\n)
  const qpDecoded = text
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  parts.push(qpDecoded);

  const combined = parts.join('\n');
  const urls = [];
  const urlRe = /https?:\/\/[^\s"'<>)\]]+/gi;
  let um;
  while ((um = urlRe.exec(combined)) !== null) {
    const cleanU = um[0].replace(/&amp;/g, '&').replace(/[.,;]+$/, '');
    if (!urls.includes(cleanU)) urls.push(cleanU);
  }

  const plain = combined
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();

  return { plain, urls };
}

export function extractCodeOrLinkFromEmail({ subject = '', from = '', plain = '', urls = [] } = {}) {
  const hay = `${subject} ${plain}`;

  // 1) Código alfanumérico exacto de 8 caracteres de Greenhouse
  //    Ej. "Copy and paste this code into the security code field on your application: X7K9m2P4"
  const ghExplicit =
    plain.match(/(?:security code|verification code|application form|paste this code)[^:]*:\s*([A-Za-z0-9]{8})\b/i) ||
    plain.match(/\bcode\s+is\s*:?\s*([A-Za-z0-9]{8})\b/i);
  if (ghExplicit && /[0-9]/.test(ghExplicit[1]) || (ghExplicit && /greenhouse/i.test(`${from} ${subject} ${plain}`))) {
    return { kind: 'code', code: ghExplicit[1], length: 8, source: 'greenhouse_8char' };
  }
  if (/greenhouse|security code for your application/i.test(`${from} ${subject}`)) {
    const tokens8 = plain.match(/\b[A-Za-z0-9]{8}\b/g) || [];
    const candidate8 = tokens8.find(
      (t) =>
        !/^(security|verifica|candidat|position|software|engineer|business|linkedin|facebook|greenhou|messages|received|attached|personal|location|question)$/i.test(
          t
        ) && (/[0-9]/.test(t) || /[A-Z].*[a-z]|[a-z].*[A-Z]/.test(t))
    );
    if (candidate8) {
      return { kind: 'code', code: candidate8, length: 8, source: 'greenhouse_token' };
    }
  }

  // 2) Código OTP numérico de 4 a 8 dígitos (Glassdoor, SmartRecruiters, Workday, Lever, Web3…)
  //    Soporta frases con mención de longitud ("código de verificación de 6 dígitos: 482913", "6-digit code: 482913")
  const otpExplicit =
    hay.match(/(?:code|c[oó]digo|pin|otp|passcode|verificaci[oó]n).{0,45}?\b(\d{4,8})\b/i) ||
    hay.match(/\b(\d{6})\b[^.]{0,40}(?:code|c[oó]digo|expire|caduca|valid|minutos|minutes)/i);
  if (otpExplicit) {
    const num = otpExplicit[1];
    if (!/^(19\d\d|202\d)$/.test(num)) {
      return { kind: 'code', code: num, length: num.length, source: 'numeric_otp' };
    }
  }

  // 3) Enlace mágico de confirmación / verificación
  const magicUrl = urls.find(
    (u) =>
      /(verify|confirm|validation|magic|activate|auth\/|token=|confirmation_token=)/i.test(u) &&
      !/(unsubscribe|privacy|terms|help\.|support\.|preferences|optout|fonts\.googleapis|w3\.org)/i.test(u)
  );
  if (magicUrl) {
    return { kind: 'link', url: magicUrl, source: 'magic_link' };
  }

  return null;
}

export async function testEmailVerifierConnection(override = null) {
  await ensureEmailVerifierTable();
  const saved = await getEmailVerifierConfig({ maskSecret: false });
  const cfg = {
    email: override?.email || saved.email,
    appPassword:
      override?.appPassword && !String(override.appPassword).includes('•')
        ? override.appPassword
        : saved.appPasswordMasked,
    imapHost: override?.imapHost || saved.imapHost,
    imapPort: override?.imapPort || saved.imapPort,
    rejectUnauthorized: override?.rejectUnauthorized
  };

  const res = await withImapSession(cfg, async (sendCmd) => {
    const sel = await sendCmd('SELECT INBOX');
    const existsMatch = sel.match(/\*\s+(\d+)\s+EXISTS/i);
    return { inboxTotal: existsMatch ? Number(existsMatch[1]) : 0 };
  });

  await dbQuery
    .run('UPDATE email_verifier_config SET last_status = ?, last_checked_at = CURRENT_TIMESTAMP WHERE id = 1', [
      `Conectado OK (${res.inboxTotal} correos en bandeja)`
    ])
    .catch(() => {});

  return { ok: true, email: cfg.email, inboxTotal: res.inboxTotal };
}

export async function fetchRecentVerificationArtifact({
  domain = '',
  company = '',
  sinceMs = Date.now() - 90000,
  timeoutMs = 28000,
  overrideConfig = null,
  log = () => {}
} = {}) {
  let cfg;
  if (overrideConfig) {
    cfg = overrideConfig;
  } else {
    if (!(await isEmailVerifierReady())) return null;
    cfg = await getEmailVerifierConfig({ maskSecret: false });
    cfg.appPassword = cfg.appPasswordMasked;
  }
  const deadline = Date.now() + timeoutMs;
  const cleanDom = String(domain || '').replace(/^(www|boards|jobs|apply)\./i, '').split('.')[0].toLowerCase();
  const cleanComp = String(company || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12);

  log(`📬 Consultando ${cfg.email} (IMAP TLS) esperando código o enlace de verificación…`, 'info');

  while (Date.now() < deadline) {
    try {
      const found = await withImapSession(cfg, async (sendCmd) => {
        const sel = await sendCmd('SELECT INBOX');
        const total = Number((sel.match(/\*\s+(\d+)\s+EXISTS/i) || [])[1] || 0);
        if (total <= 0) return null;
        const startSeq = Math.max(1, total - 7);
        const rawFetch = await sendCmd(`FETCH ${startSeq}:${total} (INTERNALDATE BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE MESSAGE-ID)] BODY.PEEK[TEXT])`);

        // Dividir por bloques "* <seq> FETCH" (soportando inicio de buffer o tras \r\n)
        const messages = (`\r\n${rawFetch}`).split(/\r\n\*\s+\d+\s+FETCH\s+\(/i).slice(1).reverse();
        for (const msgChunk of messages) {
          const idMatch = msgChunk.match(/Message-ID:\s*([^\r\n]+)/i);
          const msgSig = (idMatch ? idMatch[1].trim() : msgChunk.slice(0, 120));
          if (_consumedMessageSigs.has(msgSig)) continue;

          const intDateMatch = msgChunk.match(/INTERNALDATE\s+"([^"]+)"/i) || msgChunk.match(/Date:\s*([^\r\n]+)/i);
          if (intDateMatch) {
            const msgTs = Date.parse(intDateMatch[1]);
            if (!isNaN(msgTs) && msgTs < sinceMs - 120000) continue;
          }

          const subjRaw = (msgChunk.match(/Subject:\s*([^\r\n]+(?:\r\n[ \t]+[^\r\n]+)*)/i) || [])[1] || '';
          const fromRaw = (msgChunk.match(/From:\s*([^\r\n]+)/i) || [])[1] || '';
          const subj = decodeRfc2047(subjRaw.replace(/\r\n[ \t]+/g, ' '));
          const from = decodeRfc2047(fromRaw);
          const metaLower = `${from} ${subj}`.toLowerCase();

          const isRelevant =
            /greenhouse|glassdoor|lever|ashby|workable|smartrecruiters|recruitee|breezy|workday|web3\.career|security code|verification|verify|confirm|c[oó]digo|postulaci|application/i.test(
              metaLower
            ) ||
            (cleanDom && cleanDom.length >= 3 && metaLower.includes(cleanDom)) ||
            (cleanComp && cleanComp.length >= 3 && metaLower.includes(cleanComp));

          if (!isRelevant) continue;

          const decoded = decodeEmailBody(msgChunk);
          const artifact = extractCodeOrLinkFromEmail({
            subject: subj,
            from,
            plain: decoded.plain,
            urls: decoded.urls
          });
          if (artifact) {
            _consumedMessageSigs.add(msgSig);
            return { ...artifact, subject: subj.trim(), from: from.trim() };
          }
        }
        return null;
      });

      if (found) {
        if (!overrideConfig) {
          await dbQuery
            .run('UPDATE email_verifier_config SET last_status = ?, last_checked_at = CURRENT_TIMESTAMP WHERE id = 1', [
              `Último código/enlace verificado (${found.source})`
            ])
            .catch(() => {});
        }
        return found;
      }
    } catch (err) {
      log(`⚠️ Aviso lector Gmail: ${err.message}`, 'warning');
      break;
    }

    await new Promise((r) => setTimeout(r, Math.min(3500, Math.max(250, deadline - Date.now()))));
  }

  return null;
}
