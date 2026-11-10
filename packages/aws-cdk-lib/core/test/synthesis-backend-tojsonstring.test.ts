import { App, Aws, DefaultTokenResolver, Fn, Stack, StringConcat } from '../lib';
import type { CfnCondition } from '../lib';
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

describe('Stack.toJsonString', () => {
  test('the CloudFormation default renders literals and tokens as before', () => {
    const stack = stackWith();

    expect(stack.resolve(stack.toJsonString({ a: 1, b: ['x'] }))).toEqual('{"a":1,"b":["x"]}');
    expect(stack.resolve(stack.toJsonString({ a: 1 }, 2))).toEqual('{\n  "a": 1\n}');
    expect(stack.resolve(stack.toJsonString({ Region: Aws.REGION }))).toEqual({
      'Fn::Join': ['', ['{"Region":"', { Ref: 'AWS::Region' }, '"}']],
    });
  });

  test('the STRING_LIST path still goes through the stringify custom resource under CloudFormation', () => {
    const stack = stackWith();
    stack.resolve(stack.toJsonString({ Azs: Fn.getAzs('us-east-1') }));

    expect(JSON.stringify((stack as any)._toCloudFormation())).toContain('Custom::AWSCDKCfnJson');
  });

  test('a backend receives the object, the indentation and the resolving scope', () => {
    const backend = new RecordingBackend();
    const stack = stackWith(backend);
    const obj = { a: Aws.REGION };

    expect(stack.resolve(stack.toJsonString(obj, 4))).toEqual({ 'Fn::Probe': 'stringified' });
    expect(backend.stringified).toEqual([{ obj, options: { space: 4 }, scopePath: 'Stack' }]);
  });

  test('called unbound, it resolves through the backend of the stack that consumes the token', () => {
    const backend = new RecordingBackend();
    const app = new App();
    const custom = new Stack(app, 'Custom');
    (custom as any)[STACK_BACKEND] = backend;
    const plain = new Stack(app, 'Plain');
    const { toJsonString } = plain;

    const token = toJsonString({ a: 1 });

    expect(plain.resolve(token)).toEqual('{"a":1}');
    expect(custom.resolve(token)).toEqual({ 'Fn::Probe': 'stringified' });
    expect(backend.stringified.map(s => s.scopePath)).toEqual(['Custom']);
  });
});
