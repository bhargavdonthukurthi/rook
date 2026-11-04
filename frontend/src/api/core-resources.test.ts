// @vitest-environment node
import { beforeAll,afterAll,afterEach,expect,test } from 'vitest';
import { http,HttpResponse } from 'msw';
import { ApiClient,type RequestContext } from './client';
import { clientsApi } from './clients';
import { projectsApi } from './projects';
import { settingsApi } from './settings';
import { base,server } from '../test/identity-fixtures';
const context:RequestContext={orgId:21,userId:7,sessionKey:'one',generation:1};
let active=true;
const api=new ApiClient('http://api.test',{token:()=> 'test',current:()=>active,refresh:async()=> 'test',unauthorized:()=>undefined});
beforeAll(()=>server.listen({onUnhandledFrame:'error'}));afterEach(()=>{active=true;server.resetHandlers();});afterAll(()=>server.close());
test('core workflows export typed real endpoint adapters',()=>{expect(clientsApi).toHaveProperty('save');expect(projectsApi).toHaveProperty('saveExpense');expect(settingsApi).toHaveProperty('uploadBranding');});
test('client save uses allowlisted DTO; project children retain nested tenant and parent paths',async()=>{
 expect(clientsApi.save).toBeTypeOf('function');expect(projectsApi.saveExpense).toBeTypeOf('function');
 const requests:unknown[]=[];
 server.use(http.put(`${base}/organizations/21/clients/4`,async({request})=>{requests.push(await request.json());return HttpResponse.json({id:4,name:'Client',meta_json:{keep:1}});}),http.put(`${base}/organizations/21/projects/5/expenses/6`,async({request})=>{requests.push(await request.json());return HttpResponse.json({id:6,project_id:5,type:'Labor',description:'Cost',amount:2,date_logged:'2026-10-10',meta_json:{keep:1}});}));
 await clientsApi.save(api,context,{name:'Client',meta_json:{keep:1}},4);
 await projectsApi.saveExpense(api,context,5,{type:'Labor',description:'Cost',amount:2,date_logged:'2026-10-10',meta_json:{keep:1}},6);
 expect(requests).toEqual([{name:'Client',meta_json:{keep:1}},{type:'Labor',description:'Cost',amount:2,date_logged:'2026-10-10',meta_json:{keep:1}}]);
});
test('branding uses authenticated multipart and export/soft delete exact source query contracts',async()=>{
 expect(settingsApi.uploadBranding).toBeTypeOf('function');
 let uploaded=false,exported=false,deleted=false;
 const org={id:21,name:'Alpha',slug:'alpha',currency:'AED',business_type:'custom',plan_id:'trial',meta_json:{}};
 server.use(http.post(`${base}/organizations/21/branding/logo`,async({request})=>{expect(request.headers.get('Authorization')).toBe('Bearer test');const body=await request.formData();expect(body.get('file')).toBeInstanceOf(File);uploaded=true;return HttpResponse.json(org);}),http.get(`${base}/organizations/21/export`,({request})=>{expect(new URL(request.url).searchParams.get('include_files')).toBe('true');exported=true;return new HttpResponse('{}',{headers:{'Content-Type':'application/json'}});}),http.delete(`${base}/organizations/21`,({request})=>{expect(new URL(request.url).searchParams.get('confirm')).toBe('alpha');deleted=true;return HttpResponse.json({status:'deleted'});}));
 await settingsApi.uploadBranding(api,context,'logo',new File(['image'],'logo.png',{type:'image/png'}));
 expect(await (await settingsApi.export(api,context,true)).text()).toBe('{}');await settingsApi.offboard(api,context,'alpha');expect([uploaded,exported,deleted]).toEqual([true,true,true]);
});
test('listed API keys strip unexpected secrets and creation returns key only to caller',async()=>{
 expect(settingsApi.keys).toBeTypeOf('function');
 const row={id:2,name:'Bot',key_prefix:'rook_',scopes:['clients:read'],key:'once-secret'};
 server.use(http.get(`${base}/organizations/21/api-keys`,()=>HttpResponse.json([row])),http.post(`${base}/organizations/21/api-keys`,()=>HttpResponse.json(row)));
 expect((await settingsApi.keys(api,context))[0]).not.toHaveProperty('key');expect((await settingsApi.createKey(api,context,{name:'Bot',scopes:['clients:read'],expires_in_days:90})).key).toBe('once-secret');
 active=false;await expect(settingsApi.keys(api,context)).rejects.toMatchObject({name:'AbortError'});
});
