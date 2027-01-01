import {keys} from '../execution-core/data.mjs';
import {check} from './tracker-read.mjs';

const original = 'Microsoft.VSTS.Scheduling.OriginalEstimate', remaining = 'Microsoft.VSTS.Scheduling.RemainingWork';
export const estimateFields = j => j ? ['timetracking'] : [original,remaining];
const units = new Map([['m','m'],['minutes','m'],['minute','m'],['h','h'],['hour','h'],['hours','h'],['d','d'],['day','d'],['days','d']]);

// Azure's scheduling doubles have no intrinsic time unit. The caller supplies
// the reviewed project convention. Jira writes durations and reads seconds.
function convert(input,j,unit) {
  keys(input,['amount','unit'],'estimate');
  const {amount} = input, from = units.get(input.unit);
  check(from && Number.isFinite(amount) && amount >= 0 && amount <= Number.MAX_SAFE_INTEGER,'explicit-number-and-unit-required');
  if (j) {
    const minutes = from === 'h' ? amount * 60 : amount;
    check(from !== 'd' && Number.isSafeInteger(minutes * 60) && Number.isInteger(minutes),'use-whole-minutes-or-hours');
    return minutes + 'm';
  }
  check(['h','d'].includes(unit),'confirm-azure-project-unit');
  if (unit === from) return amount;
  check(unit === 'h' && from === 'm' && amount / 60 * 60 === amount,'incompatible-project-unit');
  return amount / 60;
}

export function estimates(j,batch,row) {
  const selected = {}, problems = [], values = {}, unit = units.get(batch.azureUnit);
  for (const source of [batch.estimates,row.estimates]) if (source !== undefined) {
    keys(source,['original','remaining'],'estimates');
    Object.assign(selected,source);
  }
  for (const [name,id] of [['original',original],['remaining',remaining]]) {
    if (!Object.hasOwn(selected,name)) continue;
    const value = name === 'remaining' && selected.remaining === 'original' ? selected.original : selected[name];
    try {values[j ? name + 'Estimate' : id] = convert(value,j,unit);}
    catch (error) {problems.push({field:name,code:error.trackerCode ?? 'explicit-number-and-unit-required'});}
  }
  return {values,problems,review:Object.keys(selected).length ? {...selected,...(!j ? {azureUnit:unit ?? null} : {})} : null};
}

export function seconds(tracking) {
  return Object.fromEntries(Object.entries(tracking).map(([key,value]) => [key + 'Seconds',Number(value.slice(0,-1))*60]));
}

export function effort(j,fields) {
  if (!j) return Object.fromEntries([...estimateFields(false),'Microsoft.VSTS.Scheduling.CompletedWork'].map(id => [id,fields[id] ?? null]));
  const t = fields.timetracking;
  return Object.fromEntries(['originalEstimateSeconds','remainingEstimateSeconds','timeSpentSeconds'].map(id => {
    const n = t?.[id];
    check((n == null && t?.[id.slice(0,-7)] == null) || Number.isSafeInteger(n) && n >= 0,'unsupported-time-representation');
    return [id,n ?? null];
  }));
}
