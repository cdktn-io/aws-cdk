import { App, Aws, CfnCondition, CfnResource, DefaultTokenResolver, Fn, Lazy, ResolutionTypeHint, ScopedAws, Stack, Stage, StringConcat, Tokenization } from '../lib';
import { probeStack } from './synthesis-backend-probe';
import { CfnReference, ReferenceRendering } from '../lib/private/cfn-reference';
import { ReferenceRenderingBeta1 } from '../lib/synthesis-backend';

describe('resolving outside a stack', () => {
  // Tokenization.resolve accepts any scope. Pristine v2.275.0 resolved these with an App, a Stage
  // or an object that is not a construct at all; the backend lookup must not turn that into an error.
  const scopes: Array<[string, () => any]> = [
    ['an App', () => new App()],
    ['a Stage', () => new Stage(new App(), 'Stage')],
    ['an object that is not a construct', () => ({})],
  ];

  test.each(scopes)('with %s as scope, intrinsics, pseudo parameters, conditions and toJsonString render as CloudFormation', (_name, scope) => {
    const owner = new Stack(new App(), 'Owner');
    const condition = new CfnCondition(owner, 'Cond');

    const resolved = Tokenization.resolve({
      join: Fn.join('-', ['a', Aws.REGION]),
      sub: Fn.sub('${A}', { A: 'b' }),
      condition,
      json: owner.toJsonString({ k: 'v' }),
    }, { scope: scope(), resolver: new DefaultTokenResolver(new StringConcat()) });

    expect(resolved).toEqual({
      join: { 'Fn::Join': ['-', ['a', { Ref: 'AWS::Region' }]] },
      sub: { 'Fn::Sub': ['${A}', { A: 'b' }] },
      condition: { Condition: 'Cond' },
      json: '{"k":"v"}',
    });
  });
});

describe('Stack.resolve', () => {
  test('joins string fragments with the backend concatenator; a CloudFormation stack still emits Fn::Join', () => {
    const { stack, backend } = probeStack();
    const plain = new Stack(new App(), 'Plain');
    const value = `x-${Lazy.string({ produce: () => 'mid' })}-${Fn.ref('Thing')}-y`;

    // RFC C5: literals merge, carriers stay carriers; nothing is stringified.
    expect(stack.resolve(value)).toEqual({
      'Fn::Probe': ['concat', ['x-mid-', { 'Fn::Probe': [`${backend.backendId}:Ref`, 'Thing'] }, '-y']],
    });
    expect(plain.resolve(value)).toEqual({ 'Fn::Join': ['', ['x-mid-', { Ref: 'Thing' }, '-y']] });
  });
});

describe('same-stack references', () => {
  function cfnSetup() {
    const stack = new Stack(new App(), 'Stack');
    const resource = new CfnResource(stack, 'Res', { type: 'Test::Res' });
    return { stack, resource };
  }

  function probeSetup() {
    const { stack, backend } = probeStack();
    const resource = new CfnResource(stack, 'Res', { type: 'Test::Res' });
    return { stack, backend, resource };
  }

  test('a backend receives the address of the reference and the resolve scope', () => {
    const { stack, backend, resource } = probeSetup();

    const resolved = stack.resolve({ a: resource.ref, b: resource.getAtt('Arn', ResolutionTypeHint.NUMBER) });

    expect(resolved).toEqual({ a: { 'Fn::Probe': 'test:probe:ref:Ref' }, b: { 'Fn::Probe': 'test:probe:ref:Arn' } });
    expect(backend.callsOf('reference')).toEqual([
      {
        hook: 'reference',
        reference: { target: resource, attribute: 'Ref', cfnResourceType: 'Test::Res', rendering: undefined, typeHint: ResolutionTypeHint.STRING, pseudo: false },
        scopePath: 'Stack',
        preparing: false,
      },
      {
        hook: 'reference',
        reference: { target: resource, attribute: 'Arn', cfnResourceType: 'Test::Res', rendering: undefined, typeHint: ResolutionTypeHint.NUMBER, pseudo: false },
        scopePath: 'Stack',
        preparing: false,
      },
    ]);
  });

  test('the template-author rendering requests reach the backend as the public enum', () => {
    const { stack, backend, resource } = probeSetup();

    // Only cloudformation-include creates these, through the package-private CfnReference.for.
    stack.resolve([
      CfnReference.for(resource, 'Arn', ReferenceRendering.FN_SUB),
      CfnReference.for(resource, 'Arn', ReferenceRendering.GET_ATT_STRING),
    ]);

    expect(backend.callsOf('reference').map(c => c.reference.rendering)).toEqual([
      ReferenceRenderingBeta1.FN_SUB,
      ReferenceRenderingBeta1.GET_ATT_STRING,
    ]);
  });

  test('scoped pseudo parameters are flagged as pseudo and anchored at the scope', () => {
    const { stack, backend, resource } = probeSetup();

    stack.resolve(new ScopedAws(resource).region);

    expect(backend.callsOf('reference').map(c => c.reference)).toEqual([
      { target: resource, attribute: 'AWS::Region', cfnResourceType: 'Test::Res', rendering: undefined, typeHint: ResolutionTypeHint.STRING, pseudo: true },
    ]);
  });

  test('an empty attribute name reaches the backend as empty, not as the display fallback', () => {
    const { stack, backend, resource } = probeSetup();

    stack.resolve(resource.getAtt(''));

    expect(backend.callsOf('reference').map(c => c.reference.attribute)).toEqual(['']);
  });

  test('the CloudFormation default renders the known answers', () => {
    const { stack, resource } = cfnSetup();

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
});
