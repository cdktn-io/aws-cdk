import { App, CfnOutput, CfnResource, Fn, Stack, Token } from '../lib';
import { SynthesisBackendSupportBeta1 } from '../lib/synthesis-backend';

class SkippedResource extends CfnResource {
  protected shouldSynthesize() {
    return false;
  }
}

describe('SynthesisBackendSupportBeta1.templateFragment', () => {
  test('is the rendered L1 view of a resource: properties, overrides, dependencies and options, unresolved', () => {
    const stack = new Stack(new App(), 'Stack');
    const dep = new CfnResource(stack, 'Dep', { type: 'Test::Dep' });
    const res = new CfnResource(stack, 'Res', { type: 'Test::Res', properties: { Name: 'a', Ref: dep.ref } });
    res.addDependency(dep);
    res.addPropertyOverride('Extra.Nested', 1);

    const fragment = SynthesisBackendSupportBeta1.templateFragment(res);

    expect(Object.keys(fragment)).toEqual(['Resources']);
    // Still unresolved: the reference is a token until it goes through Stack.resolve().
    const [logicalIdKey] = Object.keys(fragment.Resources);
    expect(Token.isUnresolved(logicalIdKey)).toBe(true);
    expect(stack.resolve(fragment)).toEqual({
      Resources: {
        Res: {
          Type: 'Test::Res',
          Properties: { Name: 'a', Ref: { Ref: 'Dep' }, Extra: { Nested: 1 } },
          DependsOn: ['Dep'],
        },
      },
    });
  });

  test('is the section an output contributes', () => {
    const stack = new Stack(new App(), 'Stack');
    const output = new CfnOutput(stack, 'Out', { value: Fn.join('-', ['a', 'b']), exportName: 'Exp' });

    expect(stack.resolve(SynthesisBackendSupportBeta1.templateFragment(output))).toEqual({
      Outputs: { Out: { Value: 'a-b', Export: { Name: 'Exp' } } },
    });
  });

  test('is empty for an element that does not synthesize', () => {
    const stack = new Stack(new App(), 'Stack');
    const skipped = new SkippedResource(stack, 'Skipped', { type: 'Test::Skipped' });

    expect(SynthesisBackendSupportBeta1.templateFragment(skipped)).toEqual({});
  });

  test('resolved fragments of all elements add up to the synthesized template resources', () => {
    const app = new App();
    const stack = new Stack(app, 'Stack');
    new CfnResource(stack, 'A', { type: 'Test::A', properties: { P: 1 } });
    new CfnResource(stack, 'B', { type: 'Test::B', properties: { Q: 'x' } });

    const fragments = stack.node.findAll()
      .filter(CfnResource.isCfnElement)
      .map(el => stack.resolve(SynthesisBackendSupportBeta1.templateFragment(el as any)));
    const merged = Object.assign({}, ...fragments.map(f => f.Resources));

    expect(merged).toEqual(app.synth().getStackByName('Stack').template.Resources);
  });
});

describe('SynthesisBackendSupportBeta1.missingContext', () => {
  test('lists the context lookups the stack reported', () => {
    const stack = new Stack(new App(), 'Stack', { env: { account: '123456789012', region: 'us-east-1' } });
    void stack.availabilityZones;

    const missing = SynthesisBackendSupportBeta1.missingContext(stack);

    expect(missing).toHaveLength(1);
    expect(missing[0]).toMatchObject({ provider: 'availability-zones', props: { account: '123456789012', region: 'us-east-1' } });
  });

  test('changing the returned list or its entries does not change the manifest', () => {
    const app = new App();
    const stack = new Stack(app, 'Stack', { env: { account: '123456789012', region: 'us-east-1' } });
    void stack.availabilityZones;

    const missing = SynthesisBackendSupportBeta1.missingContext(stack);
    (missing[0].props as any).region = 'changed';
    (missing[0] as any).key = 'changed';
    missing.pop();

    expect(app.synth().manifest.missing).toEqual([
      expect.objectContaining({ key: expect.stringContaining('us-east-1'), props: expect.objectContaining({ region: 'us-east-1' }) }),
    ]);
  });

  test('is empty for a stack without lookups', () => {
    expect(SynthesisBackendSupportBeta1.missingContext(new Stack(new App(), 'Stack'))).toEqual([]);
  });
});
