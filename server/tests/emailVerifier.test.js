// server/tests/emailVerifier.test.js — Pruebas reales de IMAP TLS (literales RFC 3501, RFC 2047 UTF-8,
// códigos de seguridad de 8 caracteres de Greenhouse, OTP numéricos y enlaces mágicos de verificación).
import assert from 'node:assert/strict';
import tls from 'tls';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  decodeRfc2047,
  findTaggedResponseEnd,
  extractCodeOrLinkFromEmail,
  testEmailVerifierConnection,
  fetchRecentVerificationArtifact
} from '../emailVerifier.js';

console.log('🧪 Iniciando tests de emailVerifier (IMAP TLS + RFC 3501 + RFC 2047)...');

// 1) Decodificación RFC 2047 (=?UTF-8?B?...?= y =?UTF-8?Q?...?=)
{
  const b64Subj = '=?UTF-8?B?VHUKIGPDs2RpZ28gZGUgdmVyaWZpY2FjacOzbg==?=';
  assert.ok(decodeRfc2047(b64Subj).includes('verificación'), 'Debe decodificar Base64 UTF-8 RFC 2047');

  const qSubj = '=?UTF-8?Q?C=C3=B3digo_de_seguridad_Greenhouse?=';
  assert.equal(decodeRfc2047(qSubj), 'Código de seguridad Greenhouse', 'Debe decodificar Q-encoding UTF-8 RFC 2047');
  console.log('  ✅ RFC 2047 Base64/Q UTF-8 verificado.');
}

// 2) Framing RFC 3501 de literales {N}\r\n (no confundir un texto interno con el cierre A003 OK)
{
  const innerBody = Buffer.from('Hola!\r\nA003 OK fake inside literal\r\nCódigo: X7K9m2P4\r\n', 'utf8');
  const frame = Buffer.concat([
    Buffer.from(`* 1 FETCH (BODY[TEXT] {${innerBody.length}}\r\n`, 'latin1'),
    innerBody,
    Buffer.from(')\r\nA003 OK FETCH completed\r\n', 'latin1')
  ]);

  // Truncado a mitad del literal -> debe devolver null (esperando más paquetes TCP)
  const partial = frame.subarray(0, 45);
  assert.equal(findTaggedResponseEnd(partial, 'A003'), null, 'No debe cortar antes de recibir todos los bytes del literal');

  // Buffer completo -> debe devolver el final exacto DESPUÉS del cierre real A003 OK
  const full = findTaggedResponseEnd(frame, 'A003');
  assert.ok(full && full.status === 'OK', 'Debe detectar el cierre real A003 OK fuera del literal');
  assert.equal(full.endPos, frame.length, 'endPos debe coincidir exactamente con el final de la respuesta IMAP');
  console.log('  ✅ Framing binario RFC 3501 para literales multi-paquete verificado.');
}

// 3) Extracción de código de 8 caracteres Greenhouse, OTP numérico y enlace mágico
{
  const gh = extractCodeOrLinkFromEmail({
    from: 'no-reply@greenhouse.io',
    subject: 'Security code for your application to Stripe',
    plain: 'Copy and paste this code into the security code field on your application: Q9mR4x2K'
  });
  assert.equal(gh?.kind, 'code');
  assert.equal(gh?.code, 'Q9mR4x2K');
  assert.equal(gh?.length, 8);

  const otp = extractCodeOrLinkFromEmail({
    from: 'security@glassdoor.com',
    subject: 'Tu código de verificación',
    plain: 'Introduce este código de verificación de 6 dígitos: 482913 para continuar.'
  });
  assert.equal(otp?.kind, 'code');
  assert.equal(otp?.code, '482913');

  const link = extractCodeOrLinkFromEmail({
    from: 'careers@fal.ai',
    subject: 'Confirm your application',
    plain: 'Please click below to confirm your email address.',
    urls: ['https://jobs.ashbyhq.com/privacy', 'https://jobs.ashbyhq.com/verify?confirmation_token=abc123xyz']
  });
  assert.equal(link?.kind, 'link');
  assert.ok(link?.url.includes('confirmation_token=abc123xyz'));
  console.log('  ✅ Extractores de código Greenhouse (8 chars), OTP numérico y enlace mágico verificados.');
}

// 4) Prueba end-to-end contra servidor IMAP TLS local real (si openssl está disponible en el sistema)
async function runLiveTlsMockTest() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imap-test-'));
  const keyPath = path.join(tmpDir, 'key.pem');
  const certPath = path.join(tmpDir, 'cert.pem');
  let hasCert = false;
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', keyPath, '-out', certPath,
      '-days', '1', '-subj', '/CN=127.0.0.1'
    ], { stdio: 'ignore' });
    hasCert = true;
  } catch {
    console.log('  ℹ️ openssl no disponible en PATH; se omite el loopback TLS (tests unitarios RFC 3501 ya verificados).');
  }
  if (!hasCert) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    return;
  }

  const nowDate = new Date().toUTCString();
  const headerLit = Buffer.from(
    `From: Greenhouse <no-reply@greenhouse.io>\r\nSubject: =?UTF-8?Q?C=C3=B3digo_de_seguridad_Greenhouse?=\r\nDate: ${nowDate}\r\nMessage-ID: <test-gh-001@greenhouse.io>\r\n\r\n`,
    'utf8'
  );
  const bodyLit = Buffer.from(
    'Hello Carlos,\r\nCopy and paste this code into the security code field on your application: Z8kP3m7N\r\n',
    'utf8'
  );

  const server = tls.createServer(
    { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) },
    (socket) => {
      socket.write('* OK Mock IMAP TLS Ready\r\n');
      let acc = '';
      socket.on('data', (chunk) => {
        acc += chunk.toString('utf8');
        let idx;
        while ((idx = acc.indexOf('\r\n')) !== -1) {
          const line = acc.slice(0, idx);
          acc = acc.slice(idx + 2);
          const m = line.match(/^(\S+)\s+(.+)$/);
          if (!m) continue;
          const [, tag, cmd] = m;
          if (/^LOGIN\b/i.test(cmd)) {
            socket.write(`${tag} OK LOGIN completed\r\n`);
          } else if (/^SELECT\b/i.test(cmd)) {
            socket.write(`* 1 EXISTS\r\n${tag} OK [READ-WRITE] SELECT completed\r\n`);
          } else if (/^FETCH\b/i.test(cmd)) {
            const payload = Buffer.concat([
              Buffer.from(`* 1 FETCH (INTERNALDATE "${nowDate}" BODY[HEADER.FIELDS (FROM SUBJECT DATE MESSAGE-ID)] {${headerLit.length}}\r\n`, 'latin1'),
              headerLit,
              Buffer.from(` BODY[TEXT] {${bodyLit.length}}\r\n`, 'latin1'),
              bodyLit,
              Buffer.from(`)\r\n${tag} OK FETCH completed\r\n`, 'latin1')
            ]);
            // Enviar en dos fragmentos TCP separados para verificar el reensamblaje RFC 3501 real
            socket.write(payload.subarray(0, 60));
            setTimeout(() => socket.write(payload.subarray(60)), 15);
          } else if (/^LOGOUT\b/i.test(cmd)) {
            socket.write(`* BYE Logging out\r\n${tag} OK LOGOUT completed\r\n`);
            socket.end();
          } else {
            socket.write(`${tag} OK\r\n`);
          }
        }
      });
    }
  );

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const conn = await testEmailVerifierConnection({
      email: 'candidate.jobs@example.com',
      appPassword: 'abcd efgh ijkl mnop',
      imapHost: '127.0.0.1',
      imapPort: port,
      rejectUnauthorized: false
    });
    assert.equal(conn.ok, true);
    assert.equal(conn.inboxTotal, 1);

    const art = await fetchRecentVerificationArtifact({
      domain: 'greenhouse.io',
      company: 'Stripe',
      sinceMs: Date.now() - 60000,
      timeoutMs: 5000,
      overrideConfig: {
        email: 'candidate.jobs@example.com',
        appPassword: 'abcd efgh ijkl mnop',
        imapHost: '127.0.0.1',
        imapPort: port,
        rejectUnauthorized: false
      }
    });
    assert.equal(art?.kind, 'code', 'Debe extraer el código vía IMAP TLS real');
    assert.equal(art?.code, 'Z8kP3m7N', 'Debe extraer exactamente Z8kP3m7N');
    assert.ok(art?.subject.includes('Código de seguridad'), 'Debe decodificar el asunto UTF-8');
    console.log('  ✅ Flujo completo IMAP TLS loopback (multi-chunk TCP + literal + Greenhouse 8-char) verificado.');
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

await runLiveTlsMockTest();
console.log('🎉 emailVerifier.test.js pasó con éxito.');
process.exit(0);
