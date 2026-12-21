import { describe, expect, it } from 'vitest';
import { parsePublicHomeOperatorCommand } from './publicHomeOperator';

const STAGING = 'ski-school-staging';
const PRODUCTION = 'ski-school-8f3ca';
const parse = (args: string, env: NodeJS.ProcessEnv = {}, interactive = false) =>
  parsePublicHomeOperatorCommand(args.split(' ').filter(Boolean), env, interactive);

describe('public home operator command', () => {
  it('only plans until --apply is given', () => {
    for (const args of ['', 'plan ', 'rebuild ', 'disable ', 'enable ']) {
      expect(parse(`${args}--project ${PRODUCTION}`)).toEqual({
        mode: 'plan',
        projectId: PRODUCTION,
      });
    }
    expect(parse(`rebuild --project ${STAGING} --apply`)).toEqual({
      mode: 'rebuild',
      projectId: STAGING,
    });
  });

  it.each([
    'rebuild --apply',
    '--project',
    '--project other-project',
    `drop --project ${STAGING} --apply`,
    `rebuild --project ${STAGING} --apply --force`,
  ])('refuses "%s"', (args) => {
    expect(() => parse(args)).toThrow();
  });

  it('refuses a conflicting environment', () => {
    expect(() =>
      parse(`rebuild --project ${STAGING} --apply`, { GCLOUD_PROJECT: PRODUCTION })
    ).toThrow('another project');
    expect(() =>
      parse(`rebuild --project ${PRODUCTION} --apply`, { FIRESTORE_EMULATOR_HOST: 'localhost:1' })
    ).toThrow('do not match');
    expect(() => parse('rebuild --project demo-ski-school-e2e --apply')).toThrow('do not match');
  });

  it('writes to Production only for a person in a terminal', () => {
    const args = `disable --project ${PRODUCTION} --apply`;
    expect(() => parse(args)).toThrow('interactive terminal');
    expect(() => parse(args, { CLAUDECODE: '1' }, true)).toThrow('interactive terminal');
    expect(() => parse(args, { CI: 'true' }, true)).toThrow('interactive terminal');
    expect(parse(args, {}, true)).toEqual({
      mode: 'disable',
      projectId: PRODUCTION,
      confirmation: `DISABLE ${PRODUCTION}`,
    });
  });
});
