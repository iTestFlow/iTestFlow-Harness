import {adoId, adoGuid, requireValue} from './config.mjs';
import {adoRequestFingerprint} from './ado-client.mjs';

function branch(value) {
  requireValue(typeof value === 'string' && value.length <= 200 && /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(value) && !value.includes('..') && !value.includes('//') && !value.endsWith('/') && !value.endsWith('.lock'), 'Invalid branch name.');
  return `refs/heads/${value}`;
}
/** Source control is independent of test retrieval, verdicts and work-item updates. */
export function createAdoSourceControl(client) {
  return Object.freeze({async createPullRequest({repository = client.configuration.repository, source, target, title, description, draft = false, execute = false}) {
    requireValue(typeof repository === 'string' && /^[^/\\?#%\x00-\x1f]{1,150}$/.test(repository) && !['.', '..'].includes(repository), 'Configure the ADO repository or pass --repository explicitly.');
    requireValue(typeof title === 'string' && title.trim() && title.length <= 400 && typeof description === 'string' && description.trim() && description.length <= 4000, 'PR title/description are required and must fit their bounds.');
    requireValue(typeof draft === 'boolean', 'Draft must be boolean.');
    const repo = await client.read(`git/repositories/${encodeURIComponent(repository)}?api-version=7.1`);
    requireValue(adoGuid(repo.id) && typeof repo.name === 'string', 'Repository response has no valid identity.');
    requireValue(repo.id.toLowerCase() === repository.toLowerCase() || repo.name.toLowerCase() === repository.toLowerCase(), 'Repository identity does not match configuration.');
    const project = await client.projectIdentity();
    requireValue(typeof repo.project?.id === 'string' && repo.project.id.toLowerCase() === project.id.toLowerCase(), 'Repository belongs to another configured project.');
    const sourceRefName = branch(source), targetRefName = target ? branch(target) : repo.defaultBranch;
    requireValue(typeof targetRefName === 'string' && targetRefName.startsWith('refs/heads/'), 'Repository has no default branch; pass --target.'); branch(targetRefName.slice(11));
    requireValue(sourceRefName !== targetRefName && sourceRefName !== repo.defaultBranch && !['main', 'master'].includes(source), 'PR source must be a non-default feature branch distinct from its target.');
    for (const name of [sourceRefName, targetRefName]) {
      const refs = await client.list(`git/repositories/${repo.id}/refs?filter=${encodeURIComponent(name.slice(5))}&api-version=7.1`);
      requireValue(refs.filter(ref => ref.name === name).length === 1, 'Source and target branches must already exist in the configured repository.');
    }
    const body = {sourceRefName, targetRefName, title, description, isDraft: draft};
    if (!execute) return {mode: 'dry-run', repositoryId: repo.id, source, target: targetRefName.slice(11), draft, title, description};
    const endpoint = `git/repositories/${repo.id}/pullrequests`, route = `${endpoint}?api-version=7.1`, request = adoRequestFingerprint(route, 'POST', body);
    return client.resume('pull-request', [repo.id, sourceRefName, targetRefName], async (saved, save) => {
      const verify = async id => {
        const after = await client.read(`${endpoint}/${id}?api-version=7.1`);
        requireValue(adoId(after.pullRequestId) === id && after.repository?.id === repo.id && Object.entries(body).every(([key, value]) => after[key] === value), 'PR readback mismatch.');
        return id;
      };
      const result = (mode, id, receipt) => ({mode, id, ...(receipt ? {receipt} : {}), url: `${client.configuration.organizationUrl}/${encodeURIComponent(client.configuration.project)}/_git/${encodeURIComponent(repo.name)}/pullrequest/${id}`});
      const legacy = !saved && client.previousReceipt('pull-request', events => events.some(event => event.requestFingerprint === request && event.operation === 'create-pull-request'));
      const priorReceipt = saved?.receipt ?? (legacy ? legacy.receipt : null);
      const receipt = priorReceipt ? legacy ? legacy.events : client.receiptEvents(priorReceipt) : [];
      const evidence = receipt.filter(event => event.requestFingerprint === (saved?.request ?? request));
      const lastCreate = evidence.findLast(event => event.operation === 'create-pull-request' && ['acknowledged', 'dispatching', 'incomplete'].includes(event.event));
      const uncertain = Boolean(priorReceipt && receipt[0]?.event !== 'authorized')
        || Boolean(lastCreate && lastCreate.effect !== 'not-executed');
      requireValue(!saved || saved.request === request || !saved.id && !uncertain, 'PR content changed. Resolve the original creation for these branches first.');
      const acknowledged = saved?.id ?? evidence.findLast(event => event.event === 'acknowledged')?.identity?.pullRequestId;
      if (acknowledged) {
        const id = await verify(adoId(acknowledged));
        save({request, id, receipt: priorReceipt});
        return result('resumed', id, priorReceipt);
      }
      const candidates = await client.list(`${route}&searchCriteria.status=active&searchCriteria.sourceRefName=${encodeURIComponent(sourceRefName)}&searchCriteria.targetRefName=${encodeURIComponent(targetRefName)}`, 'offset');
      const matching = candidates.filter(row => row.repository?.id === repo.id && row.sourceRefName === sourceRefName && row.targetRefName === targetRefName);
      requireValue(matching.length <= 1, 'PR identity is ambiguous. Inspect the active pull requests for these branches.');
      if (matching.length) {
        const id = await verify(adoId(matching[0].pullRequestId));
        save({request, id, receipt: saved?.receipt ?? null});
        return result('resumed', id, saved?.receipt);
      }
      requireValue(!uncertain, 'PR creation is uncertain. Reconcile the original attempt before retrying.');
      const delivery = client.delivery('pull-request', execute, request);
      delivery.identified({repositoryId: repo.id});
      save({request, receipt: delivery.receipt});
      let id;
      try {
        const pr = await delivery.write('create-pull-request', route, body, {method: 'POST'});
        id = adoId(pr.pullRequestId);
        save({request, id, receipt: delivery.receipt});
        delivery.identified({pullRequestId: id});
        await verify(id);
        delivery.verified({pullRequestId: id});
        return result(delivery.finish().mode, id, delivery.receipt);
      } catch (error) {throw delivery.incomplete(error, id ? {pullRequestId: id} : undefined);}
    });
  }});
}
