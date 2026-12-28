import test from 'node:test';
import assert from 'node:assert/strict';
import {cpSync, renameSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {captureAllureResults} from '../scripts/lib/reporting/allure.mjs';
import {spawnSync,execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fixture} from './fixtures/execution-core.mjs';
import {linkExampleDependencies} from './fixtures/example-dependencies.mjs';

function consumer(t, reporter) {
  const {roots} = fixture(t), root = roots.projectRoot, example = join(roots.packageRoot, 'examples');
  linkExampleDependencies(root, roots.packageRoot);
  cpSync(join(example, 'src'), join(root, 'src'), {recursive: true});
  cpSync(join(example, 'allurerc.json'), join(root, 'allurerc.json'));
  mkdirSync(join(root, 'tests'));
  writeFileSync(join(root, 'playwright.config.ts'), "export default {testDir:'tests',workers:1,retries:0,metadata:{screenshots:{mode:'always-on',area:'viewport',annotated:false}},reporter:" + reporter + "}");
  function run(script, env = {}) {
    writeFileSync(join(root, 'tests/Evidence.spec.ts'), script);
    const result = spawnSync(process.execPath, [join(example, 'node_modules/@playwright/test/cli.js'), 'test'],
      {cwd:root, encoding:'utf8', env:{...process.env,CI:'1',...env},timeout:90000});
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout + result.stderr;
  }
  return {root, run, example};
}

test('policy, native pixels, bounded data, original outcomes and optional reporter faults', t => {
  const {run} = consumer(t, "[['list']]");
  run(String.raw`
    import {test,expect} from '@playwright/test';
    import {PNG} from 'pngjs';
    import {sensitivity,reportValue,safeText,eligible,attach as deliver} from '../src/utils/Evidence';
    import {captureUi} from '../src/utils/UiScreenshot';
    import {ApiActions} from '../src/utils/ApiActions';
    import {DbActions} from '../src/utils/DbActions';
    import {gzipSync} from 'node:zlib';
    import {Readable} from 'node:stream';
    import {expectToBe,expectToHaveText,expectToHaveAttribute,expectToHaveValue} from '../src/utils/Expects';
    import {Logger} from '../src/utils/Logger';
    import {createServer} from 'node:http';
    test('protected copies',async({page,request},info)=>{
      expect(sensitivity('invalid','off')).toBe('moderate');
      expect(sensitivity('invalid','high')).toBe('high');
      expect(sensitivity('off','high')).toBe('off');
      expect(eligible({})).toBe(false);
      let timedCalls=0;
      await deliver({timeout:200,_startWallTime:Date.now(),attach(){timedCalls++;return new Promise(()=>{})}},'expired',{},100);
      expect(timedCalls).toBe(0);
      // A write already admitted to the owner step must settle there, even across the soft cutoff.
      await deliver({timeout:350,_startWallTime:Date.now(),async attach(){
        await new Promise(done=>setTimeout(done,125));timedCalls++;
      }},'delayed',{},100);
      expect(timedCalls).toBe(1);
      const sparse=[];
      sparse[4096]=1;
      expect(JSON.stringify(reportValue(Array(100).fill(sparse))).length).toBeLessThan(10000);
      expect(reportValue(18446744073709551615n)).toBe('18446744073709551615');
      expect(reportValue(-42n)).toBe('-42');
      const huge=10n**10000n;
      expect(reportValue([huge,-huge])).toEqual(['<omitted: evidence limit>','<omitted: evidence limit>']);
      const many=reportValue(Array(160).fill(10n**3500n));
      expect(many[0].length).toBe(3501);
      expect(many.at(-1)).toBe('<omitted: evidence limit>');
      let regexReads=0;
      const customized=Object.defineProperty(/example/,'source',{get(){regexReads++;return 'example'}});
      expectToBe('the pattern',customized,customized);
      const patterns=[customized,/yes/i];
      expectToBe('the patterns',patterns,patterns);
      expect(regexReads).toBe(0);
      const stream=new Readable({objectMode:true,read(){throw Error('unexpected read')}});
      stream.push('stream-private');
      stream.push(null);
      expect(reportValue(stream)).toBe('<stream omitted>');
      expect(stream.readableLength).toBe(1);
      const buffer=Buffer.alloc(8);
      Object.defineProperty(buffer,'length',{get(){throw Error('read length')}});
      expect(reportValue(buffer)).toBe('<Buffer 8 bytes>');
      expect(eligible({timeout:1})).toBe(false);
      expect(eligible({timeout:1,_startWallTime:1})).toBe(false);
      await page.setContent('<style>input{position:absolute;top:0;width:90px;height:60px;background:white}</style><input style="left:0" autocomplete=one-time-code><input style="left:120px" type=email><input style="left:240px" autocomplete=address-line1>');
      const controls=['cc-given-name','cc-additional-name','cc-family-name','tel-country-code','tel-area-code','tel-local-prefix','tel-local-suffix','tel-extension'];
      await page.evaluate(attrs=>attrs.forEach((attr,i)=>{
        const node=document.createElement('input');
        node.setAttribute('autocomplete',attr);
        node.style.cssText='top:'+(100+100*Math.floor(i/8))+'px;left:'+(i%8)*115+'px';
        document.body.append(node);
      }),[...controls,'ONE-TIME-CODE','billing CC-NUMBER','New-Password','TEL-LOCAL-PREFIX','CC-GIVEN-NAME','off']);
      const record={ACCESS_TOKEN:['hidden',null,'',{},[],{a:'hidden'}],email:'user@example.invalid',productId:42,code:'DENIED'};
      let getters=0;
      const data={record, repeated:record,get unsafe(){getters++;throw Error()},opaque:new Proxy({},{ownKeys(){getters++;throw Error()}})};
      data.cycle=data;
      const marker='hidden';
      const driver={message:'otp='+marker,code:'EREQUEST'};
      const db=new DbActions({server:'internal',database:'sales',name:'Orders',user:'fixture',password:marker});
      let failure, calls=0;
      db.pool={connected:true,request:()=>({input(){},async query(){calls++;if(failure)throw failure;return {recordset:[data],recordsets:[[data]],rowsAffected:[1]}}})};
      const assignment=value=>['password',value].join('=');
      for(const level of ['off','moderate','high']){
        process.env.DATA_SENSITIVITY=level;
        const protectedLevel=level!=='off';
        const logs=[];
        const prior=console.info;
        process.env.EXPECT_CONSOLE_LOGS='true';
        console.info=line=>logs.push(line);
        try {
          await page.evaluate(value=>{
            const input=document.querySelector('input');
            input.value=value;input.setAttribute('password',value);
            if(!document.querySelector('span'))document.body.insertAdjacentHTML('beforeend','<span>YES</span><span>OK</span>');
          },marker);
          const input=page.locator('input').first();
          for(const label of ['Password field','OTP value','password input','Access token textbox','productId field']){
            const masked=protectedLevel && label!=='productId field';
            await expectToHaveValue(label,input,marker);
            expect(info.attachments.at(-1).name.includes(marker)).toBe(!masked);
            expect(logs.at(-1).includes(marker)).toBe(!masked);
          }
          await expectToHaveAttribute('the control',input,'password',marker);
          expect(info.attachments.at(-1).name.includes(marker)).toBe(!protectedLevel);
          expect(logs.at(-1).includes(marker)).toBe(!protectedLevel);
          await expectToHaveText('the items',page.locator('span'),[/yes/i,/OK/]);
          expect(info.attachments.at(-1).name).toContain('[/yes/i, /OK/]');
          expect(logs.at(-1)).toContain('[/yes/i, /OK/]');
          const field='password';
          for(const newline of ['\n','\r\n']){
            const multiline='firstSecret'+newline+'secondSecret';
            const echoed=field+': '+multiline+newline+'Call log: GET /orders';
            const escaped=JSON.stringify({echo:multiline});
            expect(safeText(echoed,level,[multiline])).toBe(protectedLevel?echoed.replace(multiline,'***'):echoed);
            expect(safeText(escaped,level,[multiline])).toBe(protectedLevel?'{"echo":"***"}':escaped);
            const original=new Error(echoed);
            const failing=new ApiActions({fetch:async()=>{throw original}});
            await expect(failing.post('/orders',{data:{password:multiline}})).rejects.toBe(original);
            expect(JSON.parse(info.attachments.at(-1).body).message).toBe(protectedLevel?echoed.replace(multiline,'***'):echoed);
            const inline='Could not reach service'+newline+field+':'+newline+'  '+marker+newline+'Call log: GET /orders';
            const formatted='Error: {'+newline+'  "'+field+'":'+newline+'    "'+marker+'",'+newline+'  "quantity": 5}';
            for(const text of [inline,formatted]){
              const copy=safeText(text);
              expect(copy.includes(marker)).toBe(!protectedLevel);
              expect(copy).toContain(text===inline?'Call log: GET /orders':'"quantity": 5');
              Logger.info('Driver',text);
              expect(logs.at(-1).includes(marker)).toBe(!protectedLevel);
            }
            const cause=new Error(inline);
            await expect(new ApiActions({fetch:async()=>{throw cause}}).get('/orders')).rejects.toBe(cause);
            expect(JSON.parse(info.attachments.at(-1).body).message).toBe(protectedLevel?inline.replace(marker,'***'):inline);
            const broken=new DbActions({name:'Orders',server:'local',database:'sales',user:'fixture',password:String(0)});
            broken.pool={connected:true,request:()=>({query:async()=>{throw cause}})};
            await expect(broken.query('select @id')).rejects.toBe(cause);
            expect(JSON.parse(info.attachments.at(-1).body).error.message).toBe(protectedLevel?inline.replace(marker,'***'):inline);
          }
          const message='SELECT failed: '+['password','@'+marker].join('=');
          Logger.info('Driver',message);
          expect(logs.at(-1).includes(marker)).toBe(!protectedLevel);
          const abort=new DOMException(message,'AbortError');
          const api=new ApiActions({fetch:async()=>{throw abort}});
          await expect(api.get('/abort')).rejects.toBe(abort);
          const error=JSON.parse(info.attachments.at(-1).body);
          expect(error.category).toBe('AbortError');
          expect(error.message).toBe(protectedLevel?message.replace('@'+marker,'***'):message);
        } finally {console.info=prior}
        const copy=reportValue(data);
        expect(copy.record.ACCESS_TOKEN).toEqual(level==='off'?record.ACCESS_TOKEN:['***',null,'',{},[],{a:'***'}]);
        expect(copy.repeated).toEqual(copy.record);
        expect(copy.cycle).toBe('<circular>');
        expect(copy.record.email).toBe(level==='high'?'***':record.email);
        expect(copy.record.productId).toBe(42);
        expect(copy.record).not.toHaveProperty('absent');
        expect(safeText('/access_token/hidden?otp=hidden')).toBe(level==='off'?'/access_token/hidden?otp=hidden':'/access_token/***?otp=***');
        if(level!=='off'){
          const assignment=value=>'password='+value;
          expect(safeText('/orders?'+assignment('abc;hidden')+'&token=abc,hidden&id=2')).toBe('/orders?'+assignment('***')+'&token=***&id=2');
          expect(safeText('Error: access_token=hidden',level,['token'])).not.toContain('hidden');
          for(const message of ['API Key: hidden','Card Number: hidden','password: ab&hidden',assignment("ab'hidden"),'/orders?'+assignment("ab'hidden")+'&x=2','password: ab<hidden>'])
            expect(safeText(message)).not.toContain('hidden');
          expect(reportValue(new URLSearchParams('access_token%5B%5D=hidden&access_token%5B%5D=hidden'))).toEqual({'access_token[]':['***','***']});
          expect(reportValue(new URLSearchParams('password%5Bprimary%5D=hidden&user%5Bpassword%5D=hidden'))).toEqual({'password[primary]':'***','user[password]':'***'});
          expect(safeText('/login?api+key=hidden&card+number=hidden')).toBe('/login?api+key=***&card+number=***');
          expect(safeText('GET token/hidden')).toBe('GET token/***');
          expect(reportValue({otp:123456,echo:123456,message:'invalid 123456',productId:'123456789'}))
            .toEqual({otp:'***',echo:'***',message:'invalid ***',productId:'123456789'});
          const shortMask='*'.repeat(2);
          expect(reportValue({password:shortMask}).password).toBe('***');
          expect(reportValue({cvv:'123',message:'Bad CVV 123 for 12345'}).message).toBe('Bad CVV *** for 12345');
          expect(safeText("Login failed for 'sa' on sales",level,['sa'])).toBe("Login failed for '***' on sales");
          const key='token'+'[]'.repeat(8000)+'X';
          expect(reportValue({[key]:marker})[key]).toBe('***');
          for(const row of [{message:'invalid hidden',token:marker},{token:marker,message:'invalid hidden'}])
            expect(reportValue(row).message).toBe('invalid ***');
          expect(safeText('Error: otp=123 456')).toBe('Error: otp=***');
          expect(safeText('/orders?token=abc?tail')).toBe('/orders?token=***');
          expect(safeText('{"password":["a","hidden"]}')).not.toContain('hidden');
          if(level==='high')expect(safeText('/users/user%40example.org')).toBe('/users/***');
        }
        await captureUi('Action','Click',page,false);
        const image=PNG.sync.read(info.attachments.at(-1).body);
        const pixel=x=>Array.from(image.data.subarray(4*(image.width*25+x),4*(image.width*25+x)+3));
        expect(pixel(25)).toEqual(level==='off'?[255,255,255]:[255,0,255]);
        expect(pixel(155)).toEqual(level==='high'?[255,0,255]:[255,255,255]);
        expect(pixel(270)).toEqual(level==='high'?[255,0,255]:[255,255,255]);
        for(let i=0;i<controls.length;i++)expect(pixel(i*115+20+100*image.width)).toEqual(level==='high'?[255,0,255]:[255,255,255]);
        for(let i=0;i<6;i++){
          const masked=i<3?protectedLevel:i<5&&level==='high';
          expect(pixel(i*115+20+200*image.width)).toEqual(masked?[255,0,255]:[255,255,255]);
        }
        const start=info.attachments.length;
        expect((await db.query("select 'hidden', @otp",{otp:'hidden'})).rows[0] === data).toBe(true);
        const [details,results]=info.attachments.slice(start).map(a=>JSON.parse(a.body));
        expect(results.rows[0].record).toEqual(copy.record);
        expect(results.rowCount).toBe(1);
        expect(details.sql.includes('hidden')).toBe(level==='off');
        expect(details.params.otp).toBe(level==='off'?'hidden':'***');
        const response={status:()=>200,headers:()=>({}),url:()=>'/orders',body(){getters++;}};
        const headers={'content-type':'text/csv; charset=UTF-8'};
        const simple='orderId,password,quantity\r\n127,'+marker+',5\r\n128,,6\r\n';
        for(const csv of [simple,'orderId,password\n1,"a,b"','orderId,password\n1,2,3']){
          let calls=0;
          const native={...response,headers:()=>headers,body:async()=>Buffer.from(csv)};
          const first=info.attachments.length;
          expect(await new ApiActions({fetch:async()=>{calls++;return native}}).post('/orders',{headers,data:csv})).toBe(native);
          const expected=!protectedLevel?csv:csv===simple?csv.replace(marker,'***'):'<CSV omitted: unsupported structure or evidence limit>';
          expect(JSON.parse(info.attachments[first].body).body).toBe(expected);
          expect(JSON.parse(info.attachments.at(-1).body)).toBe(expected);
          expect(calls).toBe(1);
          expect((await native.body()).toString()).toBe(csv);
        }
        const sentinel='csvSentinel88';
        for(const [type,data] of [
          ['text/csv','orderId,password,reason,quantity\n127,csvSentinel88,invalid csvSentinel88,5\n128,,invalid '+assignment('hidden')+',6\n'],
          ['application/csv','reason,password,quantity\r\ninvalid csvSentinel88,,5\r\n,csvSentinel88,6\r\n'],
          ['application/xml','<order><reason>invalid csvSentinel88</reason><password>csvSentinel88</password><password></password></order>']
        ]){
          const headers={'content-type':type};
          let sent=0, reads=0;
          const native={...response,headers:()=>headers,body:async()=>{reads++;return Buffer.from(data)}};
          const error=new Error('invalid '+sentinel+'\nCall log: POST /orders');
          const stack=error.stack;
          const api=new ApiActions({fetch:async(path,options)=>{
            if(options.data!==undefined && options.data!==data)throw Error("Request changed");
            sent++;
            if(path==='/failure')throw error;
            return native;
          }});
          const expected=protectedLevel?data.replaceAll(sentinel,'***').replace('=hidden','=***'):data;
          const start=info.attachments.length;
          expect(await api.post('/orders',{headers,data})).toBe(native);
          expect(JSON.parse(info.attachments[start].body).body).toBe(expected);
          expect(JSON.parse(info.attachments.at(-1).body)).toBe(expected);
          await api.get('/orders');
          expect(JSON.parse(info.attachments.at(-1).body)).toBe(expected);
          await expect(api.post('/failure',{headers,data})).rejects.toBe(error);
          expect(error.stack).toBe(stack);
          expect(JSON.parse(info.attachments.at(-1).body).message).toBe(protectedLevel?error.message.replace(sentinel,'***'):error.message);
          native.headers=()=>({'content-type':'application/json'});
          native.body=async()=>{reads++;return Buffer.from(JSON.stringify({reason:'invalid '+sentinel}))};
          await api.post('/orders',{headers,data});
          expect(JSON.parse(info.attachments.at(-1).body).reason).toBe('invalid '+(protectedLevel?'***':sentinel));
          await api.get('/orders');
          expect(JSON.parse(info.attachments.at(-1).body).reason).toBe('invalid '+sentinel);
          expect([sent,reads]).toEqual([5,4]);
        }
        const xml='<order><password>'+marker+'</password><status>APPROVED</status></order>';
        let dispatched=0,read=0;
        const document={...response,headers:()=>({'content-type':'application/xml'}),body:async()=>{read++;return Buffer.from(xml)}};
        const xmlApi=new ApiActions({fetch:async()=>{dispatched++;return document}});
        const offsetXml=info.attachments.length;
        expect(await xmlApi.post('/orders',{data:xml})).toBe(document);
        const protectedXml=level==='off'?xml:xml.replace(marker,'***');
        expect(JSON.parse(info.attachments[offsetXml].body).body).toBe(protectedXml);
        expect(JSON.parse(info.attachments.at(-1).body)).toBe(protectedXml);
        expect([dispatched,read]).toEqual([1,1]);
        for(const body of ['<password value="'+marker+'"/>','<password value="'+marker+'">x</password>','<order value="ok"/>']){
          document.body=async()=>{read++;return Buffer.from(body)};
          const start=info.attachments.length;
          expect(await xmlApi.post('/orders',{data:body})).toBe(document);
          const expected=protectedLevel && body.includes(marker)?'<XML omitted: complex sensitive field>':body;
          expect(JSON.parse(info.attachments[start].body).body).toBe(expected);
          expect(JSON.parse(info.attachments.at(-1).body)).toBe(expected);
        }
        document.headers=()=>({'content-type':'application/' + ['password',marker].join('=')});
        expect(await xmlApi.get('/orders')).toBe(document);
        expect(JSON.parse(info.attachments.at(-1).body)).toBe('<binary body omitted>');
        expect([dispatched,read]).toEqual([5,4]);
        const suppressed=new ApiActions({fetch:async()=>response},{redactResponseBody:true});
        expect(await suppressed.get('/orders')).toBe(response);
        if(level!=='off'){
          const offset=info.attachments.length;
          const partial=JSON.stringify({password:marker,url:'?a=1&token=xyz'}).slice(0,-1);
          await suppressed.post('/orders',{data:partial});
          const request=JSON.parse(info.attachments[offset].body);
          expect(request.body).toBe('<malformed body omitted>');
          expect(JSON.stringify(request)).not.toContain('hidden');
        }
      }
      const statement='UPDATE dbo.Users SET password = @password, otp = @otp WHERE id = @id';
      const sqlStart=info.attachments.length;
      await db.query(statement,{password:marker,otp:marker,id:42});
      expect(JSON.parse(info.attachments[sqlStart].body).sql).toBe(statement);
      await db.query("SELECT 'hidden', 123456 FROM dbo.Users WHERE id = @id");
      expect(JSON.parse(info.attachments.at(-2).body).sql).toBe("SELECT '***', *** FROM dbo.Users WHERE id = @id");
      const echoStart=info.attachments.length;
      const echo=new ApiActions({fetch:async()=>({status:()=>200,url:()=>'/orders',headers:()=>({'x-echo':marker}),body:async()=>Buffer.from(JSON.stringify({message:marker}))})},{bearerTokenProvider:async()=>marker});
      await echo.post('/orders',{headers:{'x-echo':marker},data:{message:marker}});
      const copies=info.attachments.slice(echoStart).map(a=>a.body.toString());
      expect(copies).toHaveLength(3);
      expect(copies.join('')).not.toContain(marker);
      const table='orderId,password,reason,quantity\n127,csvSentinel88,invalid '+assignment('hidden')+',5\n128,,invalid '+marker+',6';
      const tableStart=info.attachments.length;
      await echo.post('/orders',{headers:{'content-type':'text/csv'},data:table});
      expect(JSON.parse(info.attachments[tableStart].body).body).toBe('orderId,password,reason,quantity\n127,***,invalid '+assignment('***')+',5\n128,,invalid ***,6');
      const query=new URLSearchParams('businessId=first');
      Object.defineProperty(query,'size',{get(){getters++;query.set('businessId','mutated');return 1}});
      const observe=new ApiActions({fetch:async(url,options)=>{
        expect(options.params.toString()).toBe('businessId=first');
        return {status:()=>200,url:()=>url,headers:()=>({}),body:async()=>Buffer.from(JSON.stringify({message:marker}))};
      }});
      await observe.post('/echo',{params:query,data:{password:marker}});
      expect(JSON.parse(info.attachments.at(-1).body).message).toBe('***');
      const original=page.screenshot, count=info.attachments.length;
      page.screenshot=async()=>{throw Error('mask unavailable')};
      await captureUi('Action','Click',page,false);
      page.screenshot=async()=>{const bytes=Buffer.alloc(24);bytes.writeUInt32BE(5000,16);bytes.writeUInt32BE(5000,20);return bytes};
      await captureUi('Action','Click',page,false);
      page.screenshot=original;
      expect(info.attachments.length).toBe(count);
      const other='fixture-private';
      failure=new Error('Conversion failure in sales for '+other);
      await expect(db.query('select @otp',{otp:{type:()=>null,value:other}})).rejects.toBe(failure);
      expect(JSON.parse(info.attachments.at(-1).body).error.message).toBe('Conversion failure in *** for ***');
      failure=driver;
      await expect(db.query('select @id')).rejects.toBe(driver);
      const fault=JSON.parse(info.attachments.at(-1).body);
      expect(fault.error).toEqual({code:'EREQUEST',message:'otp=***',phase:'query'});
      const attach=info.attach;
      try {
        info.attach=async()=>{throw Error('offline')};
        failure={get message(){getters++;throw Error()}};
        expect(await db.query('select @id').catch(error => error === failure)).toBe(true);
        failure=undefined;
        expect((await db.query('select @id')).rows[0] === data).toBe(true);
      }finally{info.attach=attach}
      expect(calls).toBe(9);
      expect(getters).toBe(0);
      const payload='雪'.repeat(300000), compressed=gzipSync(payload);
      let hits=0;
      const server=createServer((req,res)=>{hits++;res.writeHead(200,{'Content-Encoding':'gzip','Content-Length':compressed.length,'Content-Type':'text/plain'});res.end(compressed)});
      await new Promise(done=>server.listen(0,'127.0.0.1',done));
      try {
        const result=await new ApiActions(request).get('http://127.0.0.1:'+server.address().port+'/large');
        expect(info.attachments.at(-1).body.toString()).toContain('900000 bytes');
        expect(await result.text()).toBe(payload);
        expect(hits).toBe(1);
      }finally{server.close()}
    });`);
});

test('late database, API and UI work cannot report into another native attempt', t => {
  const {run,root}=consumer(t,"[['json',{outputFile:'attempts.json'}]]");
  run(`import {test,expect} from '@playwright/test';
    import {DbActions} from '../src/utils/DbActions';
    import {ApiActions} from '../src/utils/ApiActions';
    import {UiActions} from '../src/utils/UiActions';
    import {expectToHaveText} from '../src/utils/Expects';
    let release,work,reads=0,closes=0;
    const error=new Error('original driver error');
    const row={orderId:127};
    const response={status:()=>200,url:()=>'/orders',headers:()=>({}),body(){reads++;return Buffer.from('late')}};
    test('first',async()=>{
      const gate=new Promise(done=>release=done);
      let started;
      const ready=new Promise(done=>started=done);
      const db=new DbActions({name:'Orders',server:'local',database:'sales',user:'fixture',password:String(0)});
      db.pool={connected:true,request:()=>({query:async sql=>{started();await gate;if(sql==='bad')throw error;return {recordset:[row],recordsets:[[row]],rowsAffected:[1]}}})};
      const closing=new DbActions({});
      closing.connecting=gate.then(()=>({close(){closes++}}));
      const api=new ApiActions({fetch:async path=>{await gate;if(path==='/broken')throw error;return response}});
      const delayedClick=new UiActions().click({click:async()=>{await gate;throw error}}).catch(e=>e);
      const delayedExpect=expectToHaveText('late status',{_apiName:'Locator',_selector:'#value',
        _expect:async()=>{await gate;throw error}},'ready').catch(e=>e);
      const ui=new UiActions().click({click:()=>gate,page(){reads++;throw Error()}});
      work=Promise.all([db.query('good'),db.query('bad').catch(e=>e),api.get('/orders'),closing.close(),ui,api.get('/broken').catch(e=>e),delayedClick,delayedExpect]);
      await ready;
    });
    test('second',async({},info)=>{
      process.env.DATA_SENSITIVITY='invalid';
      release();
      const [result,failure,native,,,apiError,uiError,assertion]=await work;
      expect(apiError).toBe(error);
      expect(uiError).toBe(error);
      expect(assertion.message).toContain(error.message);
      expect(result.rows[0]).toBe(row);
      expect(failure).toBe(error);
      expect(native).toBe(response);
      expect([reads,closes]).toEqual([0,1]);
      expect(info.attachments).toEqual([]);
    });`,{API_CONSOLE_LOGS:'true',UI_CONSOLE_LOGS:'true',EXPECT_CONSOLE_LOGS:'true',DB_CONSOLE_LOGS:'true'});
  const second=JSON.parse(readFileSync(join(root,'attempts.json'))).suites[0].specs[1].tests[0].results[0];
  assert.deepEqual([...second.stdout,...second.stderr],[]);
});

test('a failed later generation preserves the first report without delivering it again', t => {
  const {root,run} = consumer(t, "[['./src/utils/AllureReport.ts']]");
  const first = 'reports/delivery-' + randomUUID(), second = 'reports/delivery-' + randomUUID();
  const script = "import {test} from '@playwright/test';test('native pass',async()=>{});";
  run(script, {HARNESS_ALLURE_DELIVERY:first});
  const current = join(root, 'reports/allure-report/index.html'), bytes = readFileSync(current);
  assert(existsSync(join(root,first,'index.html')));
  writeFileSync(join(root,'allurerc.json'), 'invalid');
  assert.match(run(script,{HARNESS_ALLURE_DELIVERY:second}), /test outcomes are unchanged/);
  assert.deepEqual(readFileSync(current), bytes);
  assert.equal(existsSync(join(root,second,'index.html')), false);
  assert.equal(readdirSync(join(root,'reports/allure-results')).length, 2);
  writeFileSync(join(root, 'blocked'), 'a file instead of a staging directory');
  writeFileSync(join(root, 'playwright.config.ts'), "export default {testDir:'tests',retries:0,reporter:[['./src/utils/AllureReport.ts',{resultsDir:'blocked'}]]}");
  assert.match(run(script,{HARNESS_ALLURE_DELIVERY:second}), /test outcomes are unchanged/);
  assert.deepEqual(readFileSync(current), bytes);
  assert.equal(existsSync(join(root,second,'index.html')), false);
});

test('simultaneous same-spec runs keep native files, steps, and Allure attachments with their producer', async t => {
  const {root,example}=consumer(t,"[['list']]");
  for(const file of ['playwright.config.ts','global-setup.ts']) cpSync(join(example,file),join(root,file));
  writeFileSync(join(root,'tests/Evidence.spec.ts'),`
    import {test,expect} from '@playwright/test';
    import {writeFileSync,existsSync} from 'node:fs';
    import {expectToBe} from '../src/utils/Expects';
    import {ApiActions} from '../src/utils/ApiActions';
    import {DbActions} from '../src/utils/DbActions';
    test('same spec',async({},info)=>{
      const owner=process.env.SAMPLE_OWNER;
      const path=info.outputPath('sample.txt');
      writeFileSync(path,owner);
      writeFileSync(owner+'.ready','');
      await expect.poll(()=>existsSync(process.env.PEER+'.ready'),{timeout:20000}).toBe(true);
      await info.attach('Sample',{path,contentType:'text/plain'});
      expectToBe('the user password',owner,owner);
      expectToBe('the customer’s OTP',owner,owner);
      expectToBe('the status code',42,42);
      const network=new Error('Synthetic transport unavailable');
      const driver=new Error('Synthetic query unavailable');
      let requests=0,queries=0;
      const api=new ApiActions({fetch:async()=>{requests++;throw network}});
      const db=new DbActions({name:'Orders'});
      db.pool={connected:true,request:()=>({query:async()=>{queries++;throw driver}})};
      expect(await api.get('/order').catch(e=>e===network)).toBe(true);
      expect(await db.query('select @id').catch(e=>e===driver)).toBe(true);
      expect([requests,queries]).toEqual([1,1]);
    });`);
  const owners=['synthetic-left','synthetic-right'];
  const paths=owners.map(()=> 'reports/delivery-'+randomUUID());
  await Promise.all(owners.map(async (owner,i)=>{
    const delivery=paths[i];
    const {stdout}=await promisify(execFile)(process.execPath,[join(example,'node_modules/@playwright/test/cli.js'),'test','--retries=0'],{
      cwd:root,timeout:90000,env:{...process.env,CI:'1',HARNESS_ALLURE_DELIVERY:delivery,DATA_SENSITIVITY:i?'high':'moderate',
        SAMPLE_OWNER:owner,PEER:owners[1-i],EXPECT_CONSOLE_LOGS:'true',PW_TEST_HTML_REPORT_OPEN:'never',PLAYWRIGHT_HTML_OUTPUT_DIR:join(root,delivery+'-html')}});
    assert(!stdout.includes(owner));
    assert.match(stdout,/the user password to be "\*\*\*"/);
    assert.match(stdout,/the customer’s OTP to be "\*\*\*"/);
    assert.match(stdout,/the status code to be 42/);
    assert(existsSync(join(root,delivery,'index.html')));
    assert(existsSync(join(root,delivery+'-html/index.html')));
    const report=JSON.parse(readFileSync(join(root,delivery+'-json/test-results.json'),'utf8'));
    const result=report.suites[0].specs[0].tests[0].results[0];
    const sample=result.attachments.find(item=>item.name==='Sample');
    assert(sample.path.includes(delivery.split('/')[1]+'-results'));
    assert.equal(readFileSync(sample.path,'utf8'),owner);
  }));
  const raw=join(root,'reports/allure-results');
  const found=readdirSync(raw).map(id=>{
    const folder=join(raw,id);
    const result=JSON.parse(readFileSync(join(folder,readdirSync(folder).find(f=>f.endsWith('-result.json'))),'utf8'));
    const steps=result.steps;
    assert.equal(result.status,'passed');
    assert.match(steps.find(s=>s.name==='GET /order').statusDetails.message,/Synthetic transport unavailable/);
    assert.match(steps.find(s=>s.name.startsWith('DB QUERY')).statusDetails.message,/Synthetic query unavailable/);
    assert(steps.some(s=>s.name.includes('the user password to be "***"')));
    const sample=[...result.attachments,...steps.flatMap(s=>s.attachments)].find(item=>item.name==='Sample');
    return readFileSync(join(folder,sample.source),'utf8');
  });
  assert.deepEqual(found.sort(),owners);
});

test('mixed reporter versions withhold unverifiable delivery and retain native pass',t=>{
  const {root,run}=consumer(t,"[['./src/utils/AllureReport.ts']]");
  const delivery='reports/delivery-'+randomUUID();
  const env={HARNESS_ALLURE_DELIVERY:delivery};
  const script="import {test} from '@playwright/test';test('original',async()=>{});";
  // Prior copied reporter calls the three-argument interface.
  assert.throws(()=>captureAllureResults({projectRoot:root},'reports/mixed','reports/allure-results'),/producer association/);
  // Older installed package has no attempt-verification capability.
  const link=join(root,'node_modules/playwright-pom-harness');
  renameSync(link,link+'-installed');
  mkdirSync(join(link,'scripts/lib/reporting'),{recursive:true});
  writeFileSync(join(link,'scripts/lib/reporting/allure.mjs'),"export function reserveAllureReport(){throw Error('old helper')}");
  assert.match(run(script,env),/test outcomes are unchanged/);
  assert(!existsSync(join(root,delivery,'index.html')));
});
