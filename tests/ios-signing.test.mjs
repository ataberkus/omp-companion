// Exercise the two-target TestFlight setup with in-memory responses and disposable signing material.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('TestFlight prepares an app profile with push and an independent Live Activity profile', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'omp-profiles-'));
  const filename = join(folder, 'app.mobileprovision');
  const {privateKey} = generateKeyPairSync('ec', {namedCurve:'prime256v1'});
  const config = {
    ASC_KEY_ID:'local', ASC_ISSUER_ID:'fixture', CERT_SERIAL:'000abcdef', VERSION:'1.0.0',
    ASC_KEY_P8:privateKey.export({format:'pem',type:'pkcs8'}), PROFILE_OUT:filename,
  };
  const previous = Object.keys(config).map(k => [k, process.env[k]]);
  t.after(async () => {
    for (const [key,value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(folder, {recursive:true,force:true});
  });
  Object.assign(process.env,config);
  const app = 'dev.omp.companion', activity = app + '.activity';
  const profile = (id,name,content) => ({
    id, attributes:{name, profileType:'IOS_APP_STORE', profileState:'ACTIVE', uuid:id + '-profile',
      profileContent:Buffer.from(content).toString('base64')},
    relationships:{bundleId:{data:{id}},certificates:{data:[{id:'local-cert'}]}},
  });
  const registered = [], messages = [];
  t.mock.method(console,'log',message => messages.push(message));
  t.mock.method(console,'error',() => {});
  t.mock.method(globalThis,'fetch',async (raw,{method,body}) => {
    const { pathname, searchParams } = new URL(raw);
    const reply = data => Response.json({data});
    switch (method + ' ' + pathname) {
      case 'GET /v1/bundleIds': return reply([]);
      case 'POST /v1/bundleIds': {
        const {identifier} = JSON.parse(body).data.attributes;
        registered.push(identifier);
        return reply({id:identifier});
      }
      case 'GET /v1/bundleIds/' + app + '/bundleIdCapabilities':
        return reply([{attributes:{capabilityType:'PUSH_NOTIFICATIONS'}}]);
      case 'GET /v1/apps': return reply([{id:'local-app',attributes:{bundleId:app}}]);
      case 'GET /v1/certificates': return reply([{id:'local-cert',attributes:{serialNumber:'ABCDEF'}}]);
      case 'GET /v1/profiles': {
        const name = searchParams.get('filter[name]');
        return reply(name === 'OMP Control App Store' ? [] : [profile(activity,name,'widget')]);
      }
      case 'POST /v1/profiles': {
        const request = JSON.parse(body).data;
        assert.equal(request.relationships.bundleId.data.id, app);
        return reply(profile(app,request.attributes.name,'aps-environment'));
      }
      case 'GET /v1/builds': return reply([{attributes:{version:'8'}}]);
      case 'GET /v1/apps/local-app/buildUploads': return reply([{attributes:{cfBundleVersion:'9'}}]);
      default: assert.fail('Unexpected App Store request ' + method + ' ' + pathname);
    }
  });
  await import('../ios/scripts/testflight.mjs');
  assert.deepEqual(registered,[app,activity]);
  assert.equal(await readFile(filename,'utf8'),'aps-environment');
  assert.equal(await readFile(filename + '.activity','utf8'),'widget');
  assert.deepEqual(messages,[
    'BUILD_NUMBER=10', 'PROFILE_NAME=OMP Control App Store', 'PROFILE_UUID=' + app + '-profile',
    'ACTIVITY_PROFILE_NAME=OMP Control Activity App Store', 'ACTIVITY_PROFILE_UUID=' + activity + '-profile',
  ]);
});
