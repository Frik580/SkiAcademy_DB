const { isDeepStrictEqual: equal } = require('node:util');
const { project, number } = require('./productionIdentity.json');

const agents = ['pubsub', 'eventarc'].map((service) => ({
  resource: `projects/${number}/services/${service}.googleapis.com`,
  path: `projects/${number}/services/${service}.googleapis.com:generateServiceIdentity`,
  email: `service-${number}@gcp-sa-${service}.iam.gserviceaccount.com`,
  role: `roles/${service}.serviceAgent`,
}));
const operations = Object.freeze(agents.map(({ path }) => 'POST /v1beta1/' + path));

const validId = (id) => typeof id === 'string' && /^[1-9]\d*$/.test(id);

function validateScope(a, check) {
  const history = a.baseline?.serviceAgentUniqueIds;
  const emails = agents.map(({ email }) => email);
  check(
    history &&
      typeof history === 'object' &&
      !Array.isArray(history) &&
      Object.entries(history).every(([email, id]) => emails.includes(email) && validId(id)) &&
      new Set(Object.values(history)).size === Object.keys(history).length &&
      equal(
        a.serviceIdentityWithoutHistoricalUniqueId,
        emails.filter((email) => !Object.hasOwn(history, email))
      ),
    'invalid Service Usage identity evidence or limitation'
  );
  check(
    a.project === project &&
      a.projectNumber === number &&
      ['normal', 'initial'].includes(a.mode) &&
      (['full', 'functions'].includes(a.scope)
        ? a.phases[0] === 'functions'
        : // CA-OPS-01: additive index creation may precede the Functions phase.
          a.scope === 'release' && a.phases.filter((p) => p !== 'indexes')[0] === 'functions') &&
      typeof a.baseline?.projectIamEtag === 'string' &&
      a.baseline.projectIamEtag.length > 0 &&
      equal(a.serviceIdentityOperations, operations),
    'unapproved Service Usage scope'
  );
}

function identityGuard(approval, check, revalidate) {
  const { Client } = require('firebase-tools/lib/apiv2');
  const usage = new Client({ urlPrefix: 'https://serviceusage.googleapis.com', apiVersion: 'v1' });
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

    for (const { email, role } of agents) {
      check(
        equal(
          policy.bindings?.filter((b) => b.role === role),
          [{ role, members: ['serviceAccount:' + email] }]
        ),
        'missing service agent binding ' + email
      );
    }
    return policy;
  }
  async function enabled() {
    for (const { resource } of agents) {
      const { body } = await usage.get(resource, { retries: 0, redirect: 'error' });
      check(body?.name === resource && body.state === 'ENABLED', 'API not enabled ' + resource);
    }
  }

  // prepare() starts both calls with Promise.all. Never start the second after a failed first.
  let pending = Promise.resolve();
  let baseline;
  let next = 0;
  const verified = new Set();
  return {
    complete() {
      check(verified.size === agents.length, 'incomplete Service Usage verification');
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
        await enabled();
        const before = await snapshot();
        baseline ??= before;
        check(equal(before, baseline), 'project IAM policy drift');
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
        } catch (error) {
          console.error(
            JSON.stringify({
              operation: operations[index],
              sha: approval.sha,
              status: error.status,
              body: error.context?.body,
              error: error.message,
            })
          );
          throw error;
        } finally {
          // Capture the actual response before a failed post-check can obscure it.
          if (result)
            console.error(
              JSON.stringify({
                operation: operations[index],
                sha: approval.sha,
                status: result.status,
                body: result.body,
              })
            );
          // A lost response does not imply that the server skipped the operation.
          check(equal(await snapshot(), baseline), 'project IAM policy drift');
        }
        active();
        const id = result.body?.response?.uniqueId;
        const history = approval.baseline.serviceAgentUniqueIds;
        check(
          validId(id) &&
            !verified.has(id) &&
            Object.entries(history).every(([email, old]) =>
              email === agent.email ? id === old : id !== old
            ),
          'unexpected Service Usage uniqueId ' + agent.email
        );
        check(
          result.status === 200 &&
            equal(result.body, {
              name: 'operations/finished.DONE_OPERATION',
              done: true,
              response: {
                '@type': 'type.googleapis.com/google.api.serviceusage.v1beta1.ServiceIdentity',
                email: agent.email,
                uniqueId: id,
              },
            }),
          'unexpected Service Usage result ' + agent.email
        );
        verified.add(id);
        return result;
      });
      return pending;
    },
  };
}

module.exports = { operations, validateScope, identityGuard };
