import { beforeAll,afterAll,afterEach,expect,test } from 'vitest';
import { act,screen,waitFor,within } from '@testing-library/react';
import { http,HttpResponse } from 'msw';
import { base,server } from '../../test/identity-fixtures';
import { coreSetup,coreOrg } from '../../test/core-fixtures';
beforeAll(()=>server.listen({onUnhandledFrame:'error'}));afterEach(()=>server.resetHandlers());afterAll(()=>server.close());
test('profile save posts complete payload and preserves arbitrary metadata/branding and prefs',async()=>{
 let body:Record<string,unknown>|undefined;
 const {user}=await coreSetup('/org/21/settings/profile');server.use(http.put(`${base}/organizations/21`,async({request})=>{body=await request.json() as Record<string,unknown>;return HttpResponse.json({...coreOrg,...body});}));
 const name=await screen.findByLabelText(/^Company name/);await user.clear(name);await user.type(name,'Renamed');await user.click(screen.getByRole('button',{name:'Save changes'}));
 await screen.findByText('Changes saved.');expect(body).toMatchObject({name:'Renamed',logo_url:'logo-kept',signature_url:'signature-kept',next_quote_number:18,meta_json:{unknown:{keep:1}}});expect(body).not.toHaveProperty('plan_id');
});
test('API key is shown once and never retained in caches/storage; close and identity switch remove secret',async()=>{
 const {user,queryClient,storage,router}=await coreSetup('/org/21/settings/api');
 const row={id:2,name:'Bot',key_prefix:'rook_',scopes:['clients:read'],revoked_at:null};
 server.use(http.get(`${base}/organizations/:id/api-keys`,()=>HttpResponse.json([row])),http.get(`${base}/organizations/:id/api-keys/scopes`,()=>HttpResponse.json([{scope:'clients:read',description:'Read clients'}])),http.post(`${base}/organizations/21/api-keys`,()=>HttpResponse.json({...row,key:'only-once-secret'})));
 await user.click(await screen.findByRole('button',{name:'Create key'}));const dialog=screen.getByRole('dialog');await user.type(within(dialog).getByLabelText(/^Name/),'Bot');await user.click(within(dialog).getByLabelText('clients:read'));await user.click(within(dialog).getByRole('button',{name:'Create'}));
 expect(await screen.findByText('only-once-secret')).toBeVisible();expect(JSON.stringify(queryClient.getQueryCache().getAll().map(q=>q.state.data))).not.toContain('only-once-secret');expect(JSON.stringify(queryClient.getMutationCache().getAll())).not.toContain('only-once-secret');expect(JSON.stringify([...storage.entries])).not.toContain('only-once-secret');
 await user.click(screen.getByRole('button',{name:"I've saved it"}));expect(screen.queryByText('only-once-secret')).toBeNull();
 await act(()=>router.navigate('/org/22/settings/api'));expect(screen.queryByText('only-once-secret')).toBeNull();
});
test('viewer cannot mutate settings, request keys/events/notifications, or owner-only data export',async()=>{
 const {router}=await coreSetup('/org/21/settings/profile','viewer');await screen.findByLabelText(/^Company name/);expect(screen.queryByRole('button',{name:'Save changes'})).toBeNull();
 for(const section of ['api','security','notifications','data']){await act(()=>router.navigate(`/org/21/settings/${section}`));await waitFor(()=>expect(screen.queryByRole('button',{name:'Save changes'})).toBeNull());expect(screen.queryByRole('button',{name:'Export to JSON'})).toBeNull();}
});
