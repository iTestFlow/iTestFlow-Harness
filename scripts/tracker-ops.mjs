#!/usr/bin/env node
import {parseArgs} from 'node:util';
import {consumerPath, consumerRoots} from './lib/consumer-paths.mjs';
import {readBounded} from './lib/execute/storage.mjs';
import {trackerOps} from './lib/integrations/tracker-ops.mjs';
import {check, problem} from './lib/integrations/tracker-read.mjs';

try {
  const {values,positionals,tokens} = parseArgs({allowPositionals:true,tokens:true,options:{
    input:{type:'string'},provider:{type:'string'},execute:{type:'boolean'},approval:{type:'string'},json:{type:'boolean'}}});
  check(positionals.length === 1 && tokens.filter(t => t.kind === 'option').length === Object.keys(values).length &&
    typeof values.input === 'string' && /^(?:[\w.-]+\/)*[\w.-]+\.json$/.test(values.input) &&
    !values.input.split('/').includes('..'), 'use-verb-and-relative-json-input');
  const roots = consumerRoots(), input = readBounded(consumerPath(roots,values.input),128 * 1024);
  const result = await trackerOps(roots,positionals[0],input,values);
  console.log(JSON.stringify(result));
  if (result.mode === 'recorded' && result.state !== 'COMPLETED' || ['partial','blocked','unsupported','reconciliation-required'].includes(result.mode) || result.rows?.some(row => row.problem)) process.exitCode = 1;
} catch (error) {
  const detail = /exact reviewed preview/.test(error.message) ? 'approval-mismatch' :
    /prior native batch/.test(error.message) ? 'reconcile-prior-batch' : problem(error);
  console.log(JSON.stringify({mode:'blocked',detail}));
  process.exitCode = 1;
}
