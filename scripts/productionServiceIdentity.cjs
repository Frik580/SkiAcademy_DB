const { isDeepStrictEqual: equal } = require('node:util');
const { project, number } = require('./productionIdentity.json');

const agents = ['pubsub', 'eventarc'].map((service) => ({
  path: `projects/${number}/services/${service}.googleapis.com:generateServiceIdentity`,
  email: `service-${number}@gcp-sa-${service}.iam.gserviceaccount.com`,
  role: `roles/${service}.serviceAgent`,
}));
const operations = Object.freeze(agents.map(({ path }) => 'POST /v1beta1/' + path));

function validateScope(a, check) {
  check(
    a.project === project &&
      ['normal', 'initial'].includes(a.mode) &&
      ['full', 'functions'].includes(a.scope) &&
      a.phases[0] === 'functions' &&
      typeof a.baseline?.projectIamEtag === 'string' &&
      a.baseline.projectIamEtag.length > 0 &&
      equal(a.serviceIdentityOperations, operations),
    'unapproved Service Usage scope'
  );
}

function identityGuard(approval, check, revalidate) {
  const { Client } = require('firebase-tools/lib/apiv2');
  const iam = new Client({ urlPrefix: 'https://iam.googleapis.com', apiVersion: 'v1' });
  const crm = new Client({
    urlPrefix: 'https://cloudresourcemanager.googleapis.com',
    apiVersion: 'v1',
  });
  const active = () => {
    validateScope(approval, check);
    check(Date.parse(approval.expiresAt) > Date.now(), 'expired Service Usage approval');
  };
  async function snapshot() {
    const { body: policy } = await crm.post('projects/' + project + ':getIamPolicy', {
      options: { requestedPolicyVersion: 3 },
    });
    check(policy.etag && policy.etag === approval.baseline.projectIamEtag, 'project IAM drift');
    const ids = [];
    for (const { email, role } of agents) {
      check(
        policy.bindings?.some(
          (b) =>
            b.role === role &&
            !b.condition &&
            Array.isArray(b.members) &&
            b.members.includes('serviceAccount:' + email)
        ),
        'missing service agent binding ' + email
      );
      // Google-managed accounts belong to the service producer project.
      const { body } = await iam.get('projects/-/serviceAccounts/' + email);
      check(
        body.email === email &&
          /^\d+$/.test(body.uniqueId) &&
          typeof body.uniqueId === 'string' &&
          !body.disabled,
        'missing or disabled service agent ' + email
      );
      ids.push(body.uniqueId);
    }
    check(ids[0] !== ids[1], 'duplicate service agent');
    return { policy, ids };
  }

  // prepare() starts both calls with Promise.all. Never start the second after a failed first.
  let pending = Promise.resolve();
  let baseline;
  let next = 0;
  let verified = 0;
  return {
    complete() {
      check(verified === agents.length, 'incomplete Service Usage verification');
    },
    send(client, options, request) {
      active();
      const index = next;
      const agent = agents[index];
      check(
        agent &&
          equal(client.opts, {
            urlPrefix: 'https://serviceusage.googleapis.com',
            apiVersion: 'v1beta1',
            auth: true,
          }) &&
          equal(options, {
            method: 'POST',
            path: agent.path,
            body: {},
            headers: { 'x-goog-user-project': number },
          }),
        'unexpected Service Usage request'
      );
      next++;
      const exact = structuredClone(options);
      pending = pending.then(async () => {
        const before = await snapshot();
        baseline ??= before;
        check(equal(before, baseline), 'service identity or IAM drift');
        revalidate();
        active();
        let result;
        try {
          result = await request.call(
            new Client({
              urlPrefix: 'https://serviceusage.googleapis.com',
              apiVersion: 'v1beta1',
            }),
            { ...exact, retries: 0, redirect: 'error' }
          );
        } finally {
          // A lost response does not imply that the server skipped the operation.
          check(equal(await snapshot(), baseline), 'service identity or IAM drift');
        }
        active();
        check(
          result.status === 200 &&
            equal(result.body, {
              name: 'operations/finished.DONE_OPERATION',
              done: true,
              response: {
                '@type': 'type.googleapis.com/google.api.serviceusage.v1beta1.ServiceIdentity',
                email: agent.email,
                uniqueId: before.ids[index],
              },
            }),
          'unexpected Service Usage result ' + agent.email
        );
        verified++;
        return result;
      });
      return pending;
    },
  };
}

module.exports = { operations, validateScope, identityGuard };
