import { App, Aws, CfnCondition, CfnResource, DefaultTokenResolver, Fn, Stack, StringConcat, Token, Tokenization } from '../lib';
import { STACK_BACKEND } from '../lib/private/synthesis-backend';
import type { ISynthesisBackendBeta1 } from '../lib/synthesis-backend';

/** Answers every request with a carrier naming what was asked, and records pseudo, condition and stringify calls. */
class RecordingBackend implements ISynthesisBackendBeta1 {
  public readonly backendId = 'test:recording';
  public readonly tokenResolver = new DefaultTokenResolver(new StringConcat());
  public readonly pseudos = new Array<{ name: string; scopePath: string }>();
  public readonly conditions = new Array<{ condition: CfnCondition; scopePath: string }>();
  public readonly stringified = new Array<{ obj: any; options: any; scopePath: string }>();

  public resolveReference() {
    return { 'Fn::Probe': 'reference' };
  }
  public resolveIntrinsic(name: string) {
    return { 'Fn::Probe': name };
  }
  public resolveCondition(condition: CfnCondition, context: any) {
    this.conditions.push({ condition, scopePath: context.scope.node.path });
    return { 'Fn::Probe': `condition:${condition.logicalId}` };
  }
  public resolvePseudo(name: string, context: any) {
    this.pseudos.push({ name, scopePath: context.scope.node.path });
    return { 'Fn::Probe': name };
  }
  public requireCapability() {
  }
  public stringify(obj: any, context: any, options?: any) {
    this.stringified.push({ obj, options, scopePath: context.scope.node.path });
    return { 'Fn::Probe': 'stringified' };
  }
}

function stackWith(backend?: ISynthesisBackendBeta1) {
  const app = new App();
  const stack = new Stack(app, 'Stack');
  if (backend) {
    (stack as any)[STACK_BACKEND] = backend;
  }
  return stack;
}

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
    expect(stackWith().resolve(get())).toEqual({ Ref: pseudo });
  });

  test('NOTIFICATION_ARNS stays a list token with the pseudo parameter as display hint, resolving to Ref', () => {
    expect(Token.isUnresolved(Aws.NOTIFICATION_ARNS)).toBe(true);
    expect(Aws.NOTIFICATION_ARNS).toEqual([expect.stringMatching(/^#\{Token\[AWS::NotificationARNs\.\d+\]\}$/)]);
    expect(stackWith().resolve(Aws.NOTIFICATION_ARNS)).toEqual({ Ref: 'AWS::NotificationARNs' });
  });

  test('NOTIFICATION_ARNS keeps the STRING type hint', () => {
    expect(Tokenization.reverseList(Aws.NOTIFICATION_ARNS)!.typeHint).toBe('string');
  });

  test('tokens are still allocated in declaration order, so their numbers differ and increase', () => {
    const numbers = [Aws.ACCOUNT_ID, Aws.URL_SUFFIX, Aws.PARTITION, Aws.REGION, Aws.STACK_ID, Aws.STACK_NAME, Aws.NO_VALUE]
      .map(s => Number(/\.(\d+)\]/.exec(s)![1]));
    const sorted = [...numbers].sort((a, b) => a - b);
    expect(numbers).toEqual(sorted);
    expect(new Set(numbers).size).toBe(numbers.length);
    const notification = Number(/\.(\d+)\]/.exec(Aws.NOTIFICATION_ARNS[0])![1]);
    expect(notification).toBeGreaterThan(numbers[1]);
    expect(notification).toBeLessThan(numbers[2]);
  });

  test('a backend receives the pseudo parameter name and the scope of the resolving stack', () => {
    const backend = new RecordingBackend();
    const stack = stackWith(backend);

    expect(stack.resolve([Aws.REGION, Aws.NOTIFICATION_ARNS, Aws.NO_VALUE])).toEqual([
      { 'Fn::Probe': 'AWS::Region' },
      { 'Fn::Probe': 'AWS::NotificationARNs' },
      { 'Fn::Probe': 'AWS::NoValue' },
    ]);
    expect(backend.pseudos).toEqual([
      { name: 'AWS::Region', scopePath: 'Stack' },
      { name: 'AWS::NotificationARNs', scopePath: 'Stack' },
      { name: 'AWS::NoValue', scopePath: 'Stack' },
    ]);
  });

  test('the same token resolves per stack: one stack on a backend, one on CloudFormation', () => {
    const app = new App();
    const custom = new Stack(app, 'Custom');
    (custom as any)[STACK_BACKEND] = new RecordingBackend();
    const plain = new Stack(app, 'Plain');

    expect(custom.resolve(Aws.PARTITION)).toEqual({ 'Fn::Probe': 'AWS::Partition' });
    expect(plain.resolve(Aws.PARTITION)).toEqual({ Ref: 'AWS::Partition' });
  });
});

describe('CfnCondition', () => {
  test('the CloudFormation default resolves to a Condition reference', () => {
    const stack = stackWith();
    const condition = new CfnCondition(stack, 'Cond', { expression: Fn.conditionEquals('a', 'b') });

    expect(stack.resolve(condition)).toEqual({ Condition: stack.resolve(condition.logicalId) });
    expect(stack.resolve(condition)).toEqual({ Condition: 'Cond' });
  });

  test('a backend receives the condition itself and the resolving scope', () => {
    const backend = new RecordingBackend();
    const stack = stackWith(backend);
    const condition = new CfnCondition(stack, 'Cond');

    expect(stack.resolve({ If: condition })).toEqual({ If: { 'Fn::Probe': 'condition:Cond' } });
    expect(backend.conditions).toHaveLength(1);
    expect(backend.conditions[0].condition).toBe(condition);
    expect(backend.conditions[0].scopePath).toBe('Stack');
  });

  test('the Condition section of a resource and Fn::If still render the same under CloudFormation', () => {
    const stack = stackWith();
    const condition = new CfnCondition(stack, 'Cond', { expression: Fn.conditionEquals('a', 'b') });
    new CfnResource(stack, 'Res', { type: 'Test::Res', properties: { Value: Fn.conditionIf(condition.logicalId, 'x', 'y') } });

    const template = (stack as any)._toCloudFormation();
    expect(template.Conditions).toEqual({ Cond: { 'Fn::Equals': ['a', 'b'] } });
    expect(template.Resources.Res.Properties.Value).toEqual({ 'Fn::If': ['Cond', 'x', 'y'] });
  });
});
