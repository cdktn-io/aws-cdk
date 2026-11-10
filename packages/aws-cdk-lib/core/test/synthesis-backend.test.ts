import { App, Aws, CfnResource, DefaultStackSynthesizer, DefaultTokenResolver, Fn, NestedStack, ResolutionTypeHint, ScopedAws, Stack, Stage, StringConcat, Tokenization } from '../lib';
import { CfnReference, ReferenceRendering } from '../lib/private/cfn-reference';
import { CLOUDFORMATION_TOKEN_RESOLVER } from '../lib/private/cloudformation-lang';
import { backendOf, CLOUDFORMATION_BACKEND, STACK_BACKEND } from '../lib/private/synthesis-backend';
import type { ISynthesisBackendBeta1, ReferenceTargetBeta1 } from '../lib/synthesis-backend';
import { CloudFormationSynthesisBackendBeta1, ReferenceRenderingBeta1 } from '../lib/synthesis-backend';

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
    return { [name]: args };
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
  // Selects the backend after construction, as a probe-only shortcut for tests that build the stack themselves.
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

  test('a stage nested in a backend-carrying stack does not inherit its backend', () => {
    const app = new App();
    const outer = new Stack(app, 'Outer');
    useBackend(outer, new RecordingBackend());
    const stage = new Stage(outer, 'InnerStage');

    expect(backendOf(stage)).toBe(CLOUDFORMATION_BACKEND);
  });

  test('resolving with an App as scope keeps working with a plain resolver (guards slices 3 and 4 once H2/H3 land)', () => {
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

describe('same-stack references', () => {
  function setup() {
    const app = new App();
    const stack = new Stack(app, 'Stack');
    const resource = new CfnResource(stack, 'Res', { type: 'Test::Res' });
    return { app, stack, resource };
  }

  test('a backend receives the address of the reference and the resolve scope', () => {
    const { stack, resource } = setup();
    const backend = new RecordingBackend();
    useBackend(stack, backend);

    const resolved = stack.resolve({ a: resource.ref, b: resource.getAtt('Arn', ResolutionTypeHint.NUMBER) });

    expect(resolved).toEqual({ a: { 'Fn::Probe': ['Ref', false] }, b: { 'Fn::Probe': ['Arn', false] } });
    expect(backend.references).toEqual([
      {
        reference: { target: resource, attribute: 'Ref', cfnResourceType: 'Test::Res', rendering: undefined, typeHint: ResolutionTypeHint.STRING, pseudo: false },
        scopePath: 'Stack',
      },
      {
        reference: { target: resource, attribute: 'Arn', cfnResourceType: 'Test::Res', rendering: undefined, typeHint: ResolutionTypeHint.NUMBER, pseudo: false },
        scopePath: 'Stack',
      },
    ]);
  });

  test('the template-author rendering requests reach the backend as the public enum', () => {
    const { stack, resource } = setup();
    const backend = new RecordingBackend();
    useBackend(stack, backend);

    stack.resolve([
      CfnReference.for(resource, 'Arn', ReferenceRendering.FN_SUB),
      CfnReference.for(resource, 'Arn', ReferenceRendering.GET_ATT_STRING),
    ]);

    expect(backend.references.map(r => r.reference.rendering)).toEqual([
      ReferenceRenderingBeta1.FN_SUB,
      ReferenceRenderingBeta1.GET_ATT_STRING,
    ]);
  });

  test('scoped pseudo parameters are flagged as pseudo and anchored at the scope', () => {
    const { stack, resource } = setup();
    const backend = new RecordingBackend();
    useBackend(stack, backend);

    stack.resolve(new ScopedAws(resource).region);

    expect(backend.references).toEqual([
      {
        reference: { target: resource, attribute: 'AWS::Region', cfnResourceType: 'Test::Res', rendering: undefined, typeHint: ResolutionTypeHint.STRING, pseudo: true },
        scopePath: 'Stack',
      },
    ]);
  });

  const FORMS: Array<[string, string, ReferenceRendering | undefined]> = [];
  for (const attribute of ['Ref', 'Arn', '']) {
    for (const rendering of [undefined, ReferenceRendering.FN_SUB, ReferenceRendering.GET_ATT_STRING]) {
      FORMS.push([`${attribute}/${rendering === undefined ? 'none' : ReferenceRendering[rendering]}`, attribute, rendering]);
    }
  }

  test.each(FORMS)('the CloudFormation default renders %s exactly as the value baked at creation', (_name, attribute, rendering) => {
    const { stack, resource } = setup();
    const ref = CfnReference.for(resource, attribute, rendering);

    expect(stack.resolve(ref)).toEqual(stack.resolve((ref as any).value));
  });

  test('the CloudFormation default renders the known answers', () => {
    const { stack, resource } = setup();

    expect(stack.resolve([
      resource.ref,
      resource.getAtt('Arn'),
      CfnReference.for(resource, 'Arn', ReferenceRendering.GET_ATT_STRING),
      CfnReference.for(resource, 'Ref', ReferenceRendering.GET_ATT_STRING),
      CfnReference.for(resource, 'Arn', ReferenceRendering.FN_SUB),
      CfnReference.for(resource, 'Ref', ReferenceRendering.FN_SUB),
      new ScopedAws(stack).region,
      resource.getAtt(''),
      CfnReference.for(resource, '', ReferenceRendering.GET_ATT_STRING),
      CfnReference.for(resource, '', ReferenceRendering.FN_SUB),
    ])).toEqual([
      { Ref: 'Res' },
      { 'Fn::GetAtt': ['Res', 'Arn'] },
      { 'Fn::GetAtt': 'Res.Arn' },
      { Ref: 'Res' },
      '${Res.Arn}',
      '${Res}',
      { Ref: 'AWS::Region' },
      { 'Fn::GetAtt': ['Res', ''] },
      { 'Fn::GetAtt': 'Res.' },
      '${Res.}',
    ]);
  });

  test('an empty attribute name reaches the backend as empty, not as the display fallback', () => {
    const { stack, resource } = setup();
    const backend = new RecordingBackend();
    useBackend(stack, backend);

    stack.resolve(resource.getAtt(''));

    expect(backend.references.map(r => r.reference.attribute)).toEqual(['']);
  });

  test('a cross-stack reference keeps resolving to its replacement token, not through the backend', () => {
    const app = new App();
    const producer = new Stack(app, 'Producer');
    // The consumer's synthesizer writes no CloudFormation template, which a non-CloudFormation backend requires.
    const consumer = new Stack(app, 'Consumer', { synthesizer: new class extends DefaultStackSynthesizer { public synthesize() {} }() });
    const resource = new CfnResource(producer, 'Res', { type: 'Test::Res' });
    const backend = new RecordingBackend();
    useBackend(consumer, backend);
    new CfnResource(consumer, 'User', { type: 'Test::User', properties: { Value: resource.ref } });

    app.synth();
    // Before the prepare phase assigns the replacement token, the backend is asked as for any same-stack reference.
    backend.references.length = 0;

    const exported = consumer.resolve(resource.ref);
    expect(exported).toEqual({ 'Fn::ImportValue': expect.stringMatching(/^Producer:ExportsOutputRefRes[0-9A-F]{8}$/) });
    expect(backend.references).toEqual([]);
  });
});
