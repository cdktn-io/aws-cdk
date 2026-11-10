import { App, Aws, CfnResource, DefaultTokenResolver, Fn, NestedStack, Stack, Stage, StringConcat, Tokenization } from '../lib';
import { CLOUDFORMATION_TOKEN_RESOLVER } from '../lib/private/cloudformation-lang';
import { backendOf, CLOUDFORMATION_BACKEND, STACK_BACKEND } from '../lib/private/synthesis-backend';
import type { ISynthesisBackendBeta1, ReferenceTargetBeta1 } from '../lib/synthesis-backend';
import { CloudFormationSynthesisBackendBeta1 } from '../lib/synthesis-backend';

/**
 * A backend that renders references as { 'Fn::Probe': ... } carriers and records what it was asked.
 */
class RecordingBackend implements ISynthesisBackendBeta1 {
  public readonly backendId = 'test:recording';
  public readonly tokenResolver = new DefaultTokenResolver({
    join: (l: any, r: any) => `${typeof l === 'string' ? l : JSON.stringify(l)}|${typeof r === 'string' ? r : JSON.stringify(r)}`,
  });
  public readonly references = new Array<{ reference: ReferenceTargetBeta1; scopePath: string }>();

  public resolveReference(reference: ReferenceTargetBeta1, context: any) {
    this.references.push({ reference, scopePath: context.scope.node.path });
    return { 'Fn::Probe': [reference.attribute, reference.pseudo ?? false] };
  }
  public resolveIntrinsic(name: string, args: any) {
    return { 'Fn::Probe': [name, args] };
  }
  public resolveCondition() {
    return { 'Fn::Probe': 'condition' };
  }
  public resolvePseudo(name: string) {
    return { 'Fn::Probe': name };
  }
  public requireCapability() {
  }
  public stringify(obj: any) {
    return { 'Fn::Probe': JSON.stringify(obj) };
  }
}

function useBackend(stack: Stack, backend: ISynthesisBackendBeta1) {
  // Selection through props arrives with the public API; this is the slot it will fill.
  (stack as any)[STACK_BACKEND] = backend;
}

describe('backendOf', () => {
  test('is CloudFormation, without throwing, for the app, a stage and a stack without a selected backend', () => {
    const app = new App();
    const stage = new Stage(app, 'Stage');
    const stack = new Stack(stage, 'Stack');
    const nested = new NestedStack(stack, 'Nested');
    const plain = new CfnResource(stack, 'Res', { type: 'Test::Res' });

    for (const scope of [app, stage, stack, nested, plain]) {
      expect(backendOf(scope)).toBe(CLOUDFORMATION_BACKEND);
    }
    expect(CLOUDFORMATION_BACKEND).toBe(CloudFormationSynthesisBackendBeta1.INSTANCE);
  });

  test('returns the backend of the nearest enclosing stack for any construct inside it', () => {
    const app = new App();
    const stack = new Stack(app, 'Stack');
    const other = new Stack(app, 'Other');
    const backend = new RecordingBackend();
    useBackend(stack, backend);

    const inside = new CfnResource(stack, 'Res', { type: 'Test::Res' });

    expect(backendOf(stack)).toBe(backend);
    expect(backendOf(inside)).toBe(backend);
    expect(backendOf(other)).toBe(CLOUDFORMATION_BACKEND);
  });

  test('a stage between a construct and a backend-carrying stack stops the walk', () => {
    const app = new App();
    const outer = new Stack(app, 'Outer');
    useBackend(outer, new RecordingBackend());
    const stage = new Stage(outer, 'InnerStage');

    expect(backendOf(stage)).toBe(CLOUDFORMATION_BACKEND);
  });

  test('resolving with an App as scope keeps working with a plain resolver', () => {
    const app = new App();

    const resolved = Tokenization.resolve(Fn.join('-', ['a', Aws.REGION]), {
      scope: app,
      resolver: new DefaultTokenResolver(new StringConcat()),
    });

    expect(resolved).toEqual({ 'Fn::Join': ['-', ['a', { Ref: 'AWS::Region' }]] });
  });
});

describe('Stack.resolve', () => {
  test('uses the token resolver of the stack backend', () => {
    const stack = new Stack();
    const backend = new RecordingBackend();
    expect(backend.tokenResolver).not.toBe(CLOUDFORMATION_TOKEN_RESOLVER);
    useBackend(stack, backend);

    // The backend's concatenator decides how fragments combine; CloudFormation would emit an Fn::Join.
    const value = `x-${Fn.ref('Thing')}-y`;
    const withBackend = stack.resolve(value);
    const otherStack = new Stack();

    expect(withBackend).toEqual('x-|{"Ref":"Thing"}|-y');
    expect(otherStack.resolve(value)).toEqual({ 'Fn::Join': ['', ['x-', { Ref: 'Thing' }, '-y']] });
  });

  test('stacks without a backend keep resolving through the CloudFormation resolver', () => {
    const stack = new Stack();
    expect(stack.resolve(`${Aws.REGION}!`)).toEqual({ 'Fn::Join': ['', [{ Ref: 'AWS::Region' }, '!']] });
  });
});
