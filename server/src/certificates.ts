import * as fs from 'node:fs';
import * as path from 'node:path';
import { createPrivateKey, createPublicKey, X509Certificate } from 'node:crypto';
import { CodeLens, Diagnostic, DiagnosticSeverity, Hover, MarkupKind, Position } from 'vscode-languageserver/node';
import { AnalyzedDocument, CertificateReference } from './model';
import { positionContains } from './analyzer';

export function certificateDiagnostics(document: AnalyzedDocument, workspaceRoots: readonly string[], expiryWarningDays: number): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const reference of document.certificates) {
    const resolved = resolveCertificatePath(reference.certFile, document.fileName, workspaceRoots);
    if (!resolved) continue;
    try {
      const certificate = new X509Certificate(fs.readFileSync(resolved));
      const days = Math.floor((Date.parse(certificate.validTo) - Date.now()) / 86_400_000);
      if (days < 0) diagnostics.push(issue(reference, 'tls-certificate-expired', `Certificate expired ${Math.abs(days)} day(s) ago.`, DiagnosticSeverity.Error));
      else if (days <= expiryWarningDays) diagnostics.push(issue(reference, 'tls-certificate-expiring', `Certificate expires in ${days} day(s).`));
      if (reference.keyFile) {
        const keyPath = resolveCertificatePath(reference.keyFile, document.fileName, workspaceRoots);
        if (keyPath && !keyMatches(certificate, keyPath)) diagnostics.push(issue(reference, 'tls-certificate-key-mismatch', 'Certificate and private key do not match.', DiagnosticSeverity.Error));
      }
    } catch (error: unknown) {
      diagnostics.push(issue(reference, 'tls-certificate-invalid', `Cannot inspect certificate: ${error instanceof Error ? error.message : 'invalid PEM'}.`, DiagnosticSeverity.Information));
    }
  }
  return diagnostics;
}

export function certificateHover(document: AnalyzedDocument, position: Position, workspaceRoots: readonly string[]): Hover | undefined {
  const reference = document.certificates.find((candidate) => positionContains(candidate.range, position));
  if (!reference) return undefined;
  const resolved = resolveCertificatePath(reference.certFile, document.fileName, workspaceRoots);
  if (!resolved) return { contents: { kind: MarkupKind.Markdown, value: `Certificate file: \`${reference.certFile}\`\n\nFile is outside the workspace or does not exist.` } };
  try {
    const certificate = new X509Certificate(fs.readFileSync(resolved));
    const san = certificate.subjectAltName || 'None';
    return {
      contents: {
        kind: MarkupKind.Markdown,
        value: `**Certificate** \`${reference.certFile}\`\n\n- Subject: ${escapeMarkdown(certificate.subject)}\n- Issuer: ${escapeMarkdown(certificate.issuer)}\n- Valid: ${certificate.validFrom} — ${certificate.validTo}\n- SAN: ${escapeMarkdown(san)}\n- SHA-256: \`${certificate.fingerprint256}\``,
      },
      range: reference.range,
    };
  } catch (error: unknown) {
    return { contents: { kind: MarkupKind.Markdown, value: `Cannot inspect \`${reference.certFile}\`: ${error instanceof Error ? error.message : 'invalid PEM'}.` } };
  }
}

export function certificateLenses(document: AnalyzedDocument, workspaceRoots: readonly string[]): CodeLens[] {
  return document.certificates.flatMap((reference) => {
    const resolved = resolveCertificatePath(reference.certFile, document.fileName, workspaceRoots);
    if (!resolved) return [];
    return [{
      range: reference.range,
      command: { title: 'Open in CertView', command: 'traefik.openInCertView', arguments: [resolved] },
    }];
  });
}

function resolveCertificatePath(raw: string, documentFileName: string, workspaceRoots: readonly string[]): string | undefined {
  const cleaned = raw.replace(/^file:\/\//, '');
  const candidates = path.isAbsolute(cleaned)
    ? [cleaned, ...workspaceRoots.map((root) => path.join(root, cleaned.replace(/^[/\\]+/, '')))]
    : [path.resolve(path.dirname(documentFileName), cleaned), ...workspaceRoots.map((root) => path.resolve(root, cleaned))];
  for (const candidate of candidates) {
    const inside = workspaceRoots.some((root) => isInside(root, candidate));
    if (inside && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return undefined;
}

function keyMatches(certificate: X509Certificate, keyPath: string): boolean {
  try {
    const privateKey = createPrivateKey(fs.readFileSync(keyPath));
    const keyPublic = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
    const certificatePublic = certificate.publicKey.export({ format: 'der', type: 'spki' });
    return keyPublic.equals(certificatePublic);
  } catch { return false; }
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function issue(reference: CertificateReference, code: string, message: string, severity: DiagnosticSeverity = DiagnosticSeverity.Warning): Diagnostic {
  return { range: reference.range, severity, source: 'Traefik', code, message };
}

function escapeMarkdown(value: string): string {
  return value.replace(/[\\|*_`]/g, '\\$&');
}
