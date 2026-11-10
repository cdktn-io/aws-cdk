import { App, Aws, CfnCondition, CfnResource, Fn, Stack, Token, Tokenization } from '../lib';
import { probeStack } from './synthesis-backend-probe';
import { SynthesisBackendSupportBeta1 } from '../lib/synthesis-backend';

describe('Aws.* pseudo parameters', () => {
  const ALL: Array<[string, () => any, string, string]> = [
    ['ACCOUNT_ID', () => Aws.ACCOUNT_ID, 'AWS::AccountId', 'AWS.AccountId'],
    ['URL_SUFFIX', () => Aws.URL_SUFFIX, 'AWS::URLSuffix', 'AWS.URLSuffix'],
    ['PARTITION', () => Aws.PARTITION, 'AWS::Partition', 'AWS.Partition'],
    ['REGION', () => Aws.REGION, 'AWS::Region', 'AWS.Region'],
    ['STACK_ID', () => Aws.STACK_ID, 'AWS::StackId', 'AWS.StackId'],
    ['STACK_NAME', () => Aws.STACK_NAME, 'AWS::StackName', 'AWS.StackName'],
    ['NO_VALUE', () => Aws.NO_VALUE, 'AWS::NoValue', 'AWS.NoValue'],
  ];

  test.each(ALL)('%s keeps its display hint and resolves to Ref under CloudFormation', (_n, get, pseudo, hint) => {
    expect(get()).toMatch(new RegExp(`^\\$\\{Token\\[${hint.replace('.', '\\.')}\\.\\d+\\]\\}$`));
    expect(new Stack().resolve(get())).toEqual({ Ref: pseudo });
  });

  test('NOTIFICATION_ARNS stays a list token with the pseudo parameter as display hint, resolving to Ref', () => {
    expect(Token.isUnresolved(Aws.NOTIFICATION_ARNS)).toBe(true);
    expect(Aws.NOTIFICATION_ARNS).toEqual([expect.stringMatching(/^#\{Token\[AWS::NotificationARNs\.\d+\]\}$/)]);
    expect(new Stack().resolve(Aws.NOTIFICATION_ARNS)).toEqual({ Ref: 'AWS::NotificationARNs' });
  });

  test('NOTIFICATION_ARNS keeps the STRING type hint', () => {
    expect(Tokenization.reverseList(Aws.NOTIFICATION_ARNS)!.typeHint).toBe('string');
  });

  test('a backend receives the pseudo parameter name and the scope of the resolving stack', () => {
    const { stack, backend } = probeStack();

    expect(stack.resolve([Aws.REGION, Aws.NOTIFICATION_ARNS, Aws.NO_VALUE])).toEqual([
      { 'Fn::Probe': 'test:probe:AWS::Region' },
      { 'Fn::Probe': 'test:probe:AWS::NotificationARNs' },
      { 'Fn::Probe': 'test:probe:AWS::NoValue' },
    ]);
    expect(backend.callsOf('pseudo').map(c => [c.name, c.scopePath])).toEqual([
      ['AWS::Region', 'Stack'],
      ['AWS::NotificationARNs', 'Stack'],
      ['AWS::NoValue', 'Stack'],
    ]);
  });
});

describe('CfnCondition', () => {
  test('the CloudFormation default resolves to a Condition reference', () => {
    const stack = new Stack(new App(), 'Stack');
    const condition = new CfnCondition(stack, 'Cond', { expression: Fn.conditionEquals('a', 'b') });

    expect(stack.resolve(condition)).toEqual({ Condition: 'Cond' });
  });

  test('a backend receives the condition itself and the resolving scope', () => {
    const { stack, backend } = probeStack();
    const condition = new CfnCondition(stack, 'Cond');

    expect(stack.resolve({ If: condition })).toEqual({ If: { 'Fn::Probe': ['test:probe:condition', 'Cond'] } });
    expect(backend.callsOf('condition')).toEqual([{ hook: 'condition', condition, scopePath: 'Stack', preparing: false }]);
  });

  test('a backend sees a CfnCondition inside condition functions through resolveCondition, and a resource Condition as its plain logical ID', () => {
    const { stack, backend } = probeStack();
    const condition = new CfnCondition(stack, 'Cond', { expression: Fn.conditionEquals('a', 'b') });
    const res = new CfnResource(stack, 'Res', {
      type: 'Test::Res',
      properties: { Value: Fn.conditionNot(condition) },
    });
    res.cfnOptions.condition = condition;

    const fragment = stack.resolve(SynthesisBackendSupportBeta1.templateFragment(res)).Resources.Res;

    expect(fragment.Condition).toEqual('Cond');
    expect(fragment.Properties.Value).toEqual({
      'Fn::Probe': ['test:probe:Fn::Not', [{ 'Fn::Probe': ['test:probe:condition', 'Cond'] }]],
    });
    expect(backend.callsOf('condition').map(c => c.condition)).toEqual([condition]);
  });
});
