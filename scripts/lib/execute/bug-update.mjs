import {relative, join} from 'node:path';
import {data, fingerprint, keys, requireThat, unique} from '../execution-core/data.mjs';
import {inspectScreenshot} from '../bug-report/annotations.mjs';
import {createTrackerClient} from '../integrations/selection.mjs';
import {itemProvider, reviewedText} from '../integrations/existing-item.mjs';
import {deliverItem, approvedDecision} from '../integrations/item-delivery.mjs';
import {collectExecution, readVerifiedEvidence} from './report.mjs';
import {assertionAttempt, verifyBug, verificationText} from './bug-verification.mjs';
import {ownedFile, readExecution, readOptional, writeJson} from './storage.mjs';

function selectedEvidence(roots, view, verification, file, maximum) {
  keys(file, ['runId', 'id', 'sha256', 'privacy', 'relevance', 'pixels'], 'selected evidence');
  const run = view.runs.find(row => row.runId === file.runId && row.state === 'ASSESSED');
  const record = run?.result.evidence.find(row => row.id === file.id);
  const reviewed = verification.variants.flatMap(v => v.attempts).find(a => a.runId === file.runId)?.reviewedChecks;
  requireThat(record?.sanitized && record.sha256 === file.sha256 && file.privacy === true && file.relevance === true &&
    record.bytes <= maximum && run.conditions.some(c => reviewed?.includes(c.id) && c.evidenceIds.includes(file.id) &&
      assertionAttempt(run, c)?.identity.attemptId === record.identity.attemptId),
    'Evidence must be registered, sanitized, reviewed and tied to the exact assertion attempt.');
  const bytes = readVerifiedEvidence(run.roots, record);
  let extension = 'json';
  if (record.kind === 'screenshot') {
    requireThat(file.pixels === true, 'Inspect the exact screenshot pixels before upload.');
    const path = relative(roots.projectRoot, join(run.roots.runRoot, record.path)).replaceAll('\\', '/');
    inspectScreenshot(roots, path, file.sha256, maximum);
    extension = bytes[0] === 137 ? 'png' : 'jpg';
  } else {
    requireThat(['assertion', 'observation', 'response'].includes(record.kind), 'Select screenshot or sanitized check evidence.');
    const text = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
    reviewedText(text, maximum);
    const parsed = data(JSON.parse(text), maximum);
    reviewedText(JSON.stringify(parsed), maximum);
  }
  return {bytes, info: {runId: file.runId, id: file.id, sha256: file.sha256, bytes: bytes.length, name: `e-${file.sha256.slice(0, 24)}.${extension}`}};
}

export async function updateBug(roots, executionId, input, options, dependencies) {
  keys(input, ['comment', 'attachments', 'transition'], 'requested effects');
  requireThat(input.comment === undefined || typeof input.comment === 'boolean', 'Select the verification comment explicitly.');
  const selected = input.attachments ?? [];
  requireThat(Array.isArray(selected) && selected.length <= 10, 'Select at most ten evidence records.');
  unique(selected.map(row => row.sha256), 'attachment');
  const {scope} = readExecution(roots, executionId).source;
  requireThat(scope.kind === 'bug', 'An update requires an existing defect.');
  const captured = scope.item, provider = captured.target.provider;
  const approved = options.execute && options.approval && approvedDecision(roots, captured.target, executionId, options.approval);
  const view = collectExecution(roots, executionId), verification = verifyBug(roots, view);
  const readOnly = approved && (verification.integrity || approved !== verification.decision);
  requireThat(readOnly || !verification.integrity, 'Integrity failures block delivery.');
  if (view.execution.fromSnapshot && !view.runs.length) {
    return {mode: 'blocked', fingerprint: null, problems: ['Run and review this snapshot before delivering an update.']};
  }
  let transition = input.transition ?? null;
  const exclusions = [];
  if (transition) {
    const {intent} = transition;
    requireThat(['close', 'resolve', 'reopen', 'reactivate'].includes(intent), 'Unknown lifecycle action.');
    const closing = ['close', 'resolve'].includes(intent);
    const confirmedHere = verification.variants.some(v => v.attempts.some(a => a.finding === 'present'));
    if (closing ? verification.outcome !== 'Fixed' : verification.outcome !== 'Still Reproducible' || !confirmedHere) {
      exclusions.push(`${intent} condition unmet for ${verification.outcome}`); transition = null;
    }
  }
  if (!readOnly && !input.comment && !selected.length && !transition) return {mode: 'no-op', exclusions};
  const client = createTrackerClient(roots, {...dependencies, provider});
  requireThat(itemProvider(client) === provider && client.configuration.project === captured.target.project &&
    (client.configuration.siteUrl ?? client.configuration.organizationUrl) === captured.target.site, 'Original item belongs to a different destination.');
  const maximum = client.configuration.bugs?.maxAttachmentBytes ?? 2 * 1024 * 1024;
  const request = readOnly ? null : data({comment: input.comment ? verificationText(verification) : null,
    attachments: selected.map(row => selectedEvidence(roots, view, verification, row, maximum).info), transition, exclusions});
  return deliverItem(roots, client, {captured, support: view.source.scope.support, executionId, decision: verification.decision, request,
    execute: options.execute, approval: options.approval, inventory: dependencies.inventory,
    reassess() {
      const current = verifyBug(roots, collectExecution(roots, executionId));
      requireThat(current.decision === verification.decision && !current.integrity, 'Verification changed. Review a new preview.');
    },
    bytesFor(file) {
      const original = selected.find(row => row.sha256 === file.sha256);
      const current = selectedEvidence(roots, view, verification, original, maximum);
      requireThat(fingerprint(current.info) === fingerprint(file), 'Selected attachment changed.');
      return current.bytes;
    },
    onProgress(value) {
      // The tracker lock serializes progress. Replace a retry in place and
      // retain receipts from other approvals, including earlier decisions.
      const path = ownedFile(roots, executionId, 'verification/deliveries.json');
      const batches = readOptional(path)?.batches ?? [];
      const index = batches.findIndex(row => row.approved === value.approved);
      batches[index < 0 ? batches.length : index] = value;
      writeJson(path, {batches});
    }
  });
}
