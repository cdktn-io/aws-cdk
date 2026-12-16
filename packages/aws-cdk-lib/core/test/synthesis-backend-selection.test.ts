import { App, Aws, CfnOutput, CfnResource, DefaultStackSynthesizer, Fn, NestedStack, Stack, Stage, StackSynthesizer } from '../lib';
import type { IReusableStackSynthesizer } from '../lib';
import { NoTemplateSynthesizer, ProbeBackend } from './synthesis-backend-probe';
import type { ISynthesisBackendBeta1 } from '../lib/synthesis-backend';
import { CloudFormationSynthesisBackendBeta1, SynthesisBackendSupportBeta1 } from '../lib/synthesis-backend';

function region(stack: Stack) {
  return stack.resolve(Aws.REGION);
}

const probeRegion = (id: string) => ({ 'Fn::Probe': `${id}:AWS::Region` });
const cfnRegion = { Ref: 'AWS::Region' };

describe('selecting a synthesis backend', () => {
  test('without a backend everything stays CloudFormation', () => {
    const app = new App();
    const stage = new Stage(app, 'Stage');
    const stack = new Stack(stage, 'Stack');

    expect(region(stack)).toEqual(cfnRegion);
    expect(stack.resolve(Fn.join('-', ['a', Aws.REGION]))).toEqual({ 'Fn::Join': ['-', ['a', cfnRegion]] });
  });

  test('a backend on the App applies to its stacks', () => {
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('app') });
    const stack = new Stack(app, 'Stack');

    expect(region(stack)).toEqual(probeRegion('app'));
  });

  test('a Stage inherits the App backend and may override it, and a nested Stage inherits from its parent Stage', () => {
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('app') });
    const inheriting = new Stage(app, 'Inheriting');
    const overriding = new Stage(app, 'Overriding', { synthesisBackendBeta1: new ProbeBackend('stage') });
    const nestedInOverriding = new Stage(overriding, 'Nested');
    const nestedOverride = new Stage(overriding, 'NestedOverride', { synthesisBackendBeta1: CloudFormationSynthesisBackendBeta1.INSTANCE });

    expect(region(new Stack(inheriting, 'S'))).toEqual(probeRegion('app'));
    expect(region(new Stack(overriding, 'S'))).toEqual(probeRegion('stage'));
    expect(region(new Stack(nestedInOverriding, 'S'))).toEqual(probeRegion('stage'));
    expect(region(new Stack(nestedOverride, 'S'))).toEqual(cfnRegion);
  });

  test('a Stack prop overrides the Stage and App backend, and CloudFormation can be pinned per stack', () => {
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('app') });
    const stage = new Stage(app, 'Stage', { synthesisBackendBeta1: new ProbeBackend('stage') });

    const own = new Stack(stage, 'Own', { synthesisBackendBeta1: new ProbeBackend('stack') });
    const pinned = new Stack(app, 'Pinned', { synthesisBackendBeta1: CloudFormationSynthesisBackendBeta1.INSTANCE });
    const plain = new Stack(app, 'Plain');

    expect(region(own)).toEqual(probeRegion('stack'));
    expect(region(pinned)).toEqual(cfnRegion);
    expect(region(plain)).toEqual(probeRegion('app'));
  });

  test('a stack created inside a stack inherits the enclosing stack backend, not the App backend', () => {
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('app') });
    const outer = new Stack(app, 'Outer', { synthesisBackendBeta1: new ProbeBackend('outer') });
    const inner = new Stack(outer, 'Inner');
    const innerOverride = new Stack(outer, 'InnerOverride', { synthesisBackendBeta1: new ProbeBackend('inner') });

    expect(region(inner)).toEqual(probeRegion('outer'));
    expect(region(innerOverride)).toEqual(probeRegion('inner'));
  });

  test('a stack inside a pinned CloudFormation stack stays CloudFormation in a non-CloudFormation app', () => {
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('app') });
    const pinned = new Stack(app, 'Pinned', { synthesisBackendBeta1: CloudFormationSynthesisBackendBeta1.INSTANCE });
    const inner = new Stack(pinned, 'Inner');

    expect(region(inner)).toEqual(cfnRegion);
  });

  test('limitation: a Stage inside a stack takes the App backend, not the enclosing stack backend', () => {
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('app') });
    const pinned = new Stack(app, 'Pinned', { synthesisBackendBeta1: CloudFormationSynthesisBackendBeta1.INSTANCE });
    const stage = new Stage(pinned, 'InnerStage');

    expect(region(new Stack(stage, 'S'))).toEqual(probeRegion('app'));
  });

  test('a NestedStack inherits the backend of its parent stack', () => {
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('app') });
    const parent = new Stack(app, 'Parent', { synthesisBackendBeta1: new ProbeBackend('parent') });
    const nested = new NestedStack(parent, 'Nested');

    expect(region(nested)).toEqual(probeRegion('parent'));
  });

  test('resolving in a construct under a stack uses that stack backend (mixed app)', () => {
    const app = new App();
    const probe = new Stack(app, 'Probe', { synthesisBackendBeta1: new ProbeBackend('probe') });
    const cfn = new Stack(app, 'Cfn');
    const probeRes = new CfnResource(probe, 'Res', { type: 'Test::Res', properties: { Region: Aws.REGION } });
    const cfnRes = new CfnResource(cfn, 'Res', { type: 'Test::Res', properties: { Region: Aws.REGION } });

    expect(probe.resolve(SynthesisBackendSupportBeta1.templateFragment(probeRes)).Resources.Res.Properties).toEqual({ Region: probeRegion('probe') });
    expect(cfn.resolve(SynthesisBackendSupportBeta1.templateFragment(cfnRes)).Resources.Res.Properties).toEqual({ Region: cfnRegion });
  });
});

describe('the backend stack synthesizer', () => {
  test('is used when no synthesizer is passed, and wins over the App defaultStackSynthesizer', () => {
    const nominated = new NoTemplateSynthesizer();
    const app = new App({
      synthesisBackendBeta1: new ProbeBackend('app', { stackSynthesizer: nominated }),
      defaultStackSynthesizer: new DefaultStackSynthesizer(),
    });
    const stack = new Stack(app, 'Stack');

    // reusableBind binds a copy whose prototype is the nominated instance.
    expect(Object.getPrototypeOf(stack.synthesizer)).toBe(nominated);
  });

  test('wins over an explicit synthesizer prop, which it can read as the requested synthesizer', () => {
    const nominated = new NoTemplateSynthesizer();
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('app', { stackSynthesizer: nominated }) });
    const explicit = new DefaultStackSynthesizer();
    const stack = new Stack(app, 'Stack', { synthesizer: explicit });

    expect(Object.getPrototypeOf(stack.synthesizer)).toBe(nominated);
    expect(SynthesisBackendSupportBeta1.requestedStackSynthesizer(stack)).toBe(explicit);
    expect(SynthesisBackendSupportBeta1.requestedStackSynthesizer(new Stack(app, 'Plain'))).toBeUndefined();
  });

  test('an explicit synthesizer prop is bound as before on a backend that nominates none', () => {
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('app') });
    const explicit = new NoTemplateSynthesizer();
    const stack = new Stack(app, 'Stack', { synthesizer: explicit });

    expect(Object.getPrototypeOf(stack.synthesizer)).toBe(explicit);
    expect(SynthesisBackendSupportBeta1.requestedStackSynthesizer(stack)).toBeUndefined();
  });

  test('a NestedStack is rebound to the nominated synthesizer and has no requested synthesizer', () => {
    const nominated = new NoTemplateSynthesizer();
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('app', { stackSynthesizer: nominated }) });
    const nested = new NestedStack(new Stack(app, 'Parent'), 'Nested');

    expect(Object.getPrototypeOf(nested.synthesizer)).toBe(nominated);
    expect(SynthesisBackendSupportBeta1.requestedStackSynthesizer(nested)).toBeUndefined();
  });

  test('the backend of a Stack prop supplies the synthesizer, not the App backend', () => {
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('app', { stackSynthesizer: new NoTemplateSynthesizer() }) });
    const stack = new Stack(app, 'Stack', { synthesisBackendBeta1: new ProbeBackend('stack') });

    expect(stack.synthesizer).not.toBeInstanceOf(NoTemplateSynthesizer);
  });

  test('fails at stack creation when the nominated synthesizer is not reusable', () => {
    // A JS-implemented backend can nominate any IStackSynthesizer; one without reusableBind would be
    // bound in place, the same instance for every stack on the backend.
    class InPlaceSynthesizer extends StackSynthesizer {
      public addFileAsset(): any { return undefined; }
      public addDockerImageAsset(): any { return undefined; }
      public synthesize() { }
    }
    const backend = new ProbeBackend('test:probe', { stackSynthesizer: new InPlaceSynthesizer() as unknown as IReusableStackSynthesizer });
    const app = new App({ synthesisBackendBeta1: backend });

    expect(() => new Stack(app, 'Stack')).toThrow(
      "Stack 'Stack' would use the stack synthesizer nominated by the synthesis backend 'test:probe', but that synthesizer has no 'reusableBind' method",
    );
    expect(() => new Stack(app, 'Explicit', { synthesizer: new DefaultStackSynthesizer() })).toThrow(
      "Stack 'Explicit' would use the stack synthesizer nominated by the synthesis backend 'test:probe', but that synthesizer has no 'reusableBind' method",
    );
  });
});

describe('an explicit synthesizer prop on a backend that nominates one', () => {
  /** Records what `requestedStackSynthesizer` answers while each stack binds it. */
  class RecordingSynthesizer extends NoTemplateSynthesizer {
    public readonly seen = new Array<[string, unknown]>();
    public reusableBind(stack: Stack) {
      this.seen.push([stack.node.path, SynthesisBackendSupportBeta1.requestedStackSynthesizer(stack)]);
      return super.reusableBind(stack);
    }
  }

  test('is readable from the nominated synthesizer while it binds the stack', () => {
    const nominated = new RecordingSynthesizer();
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('app', { stackSynthesizer: nominated }) });
    const explicit = new DefaultStackSynthesizer({ qualifier: 'custom' });
    new Stack(app, 'Explicit', { synthesizer: explicit });
    new Stack(app, 'Plain');

    expect(nominated.seen).toEqual([['Explicit', explicit], ['Plain', undefined]]);
  });

  test('is not bound, so one instance can be requested by several stacks', () => {
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('app', { stackSynthesizer: new NoTemplateSynthesizer() }) });
    const explicit = new DefaultStackSynthesizer();
    const a = new Stack(app, 'A', { synthesizer: explicit });
    const b = new Stack(app, 'B', { synthesizer: explicit });

    expect(SynthesisBackendSupportBeta1.requestedStackSynthesizer(a)).toBe(explicit);
    expect(SynthesisBackendSupportBeta1.requestedStackSynthesizer(b)).toBe(explicit);
    expect(explicit.bootstrapQualifier).toBeUndefined();
  });

  test('no longer fails at synthesis with a CloudFormation synthesizer: the backend owns the stack', () => {
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('test:probe', { stackSynthesizer: new NoTemplateSynthesizer() }) });
    new Stack(app, 'Stack', { synthesizer: new DefaultStackSynthesizer() });

    const assembly = app.synth();

    expect(assembly.tryGetArtifact('Stack')).toBeUndefined();
  });

  test('is handed over for a stack under a Stage whose backend nominates the synthesizer', () => {
    const nominated = new NoTemplateSynthesizer();
    const app = new App();
    const stage = new Stage(app, 'Stage', { synthesisBackendBeta1: new ProbeBackend('stage', { stackSynthesizer: nominated }) });
    const explicit = new DefaultStackSynthesizer();
    const stack = new Stack(stage, 'Stack', { synthesizer: explicit });

    expect(Object.getPrototypeOf(stack.synthesizer)).toBe(nominated);
    expect(SynthesisBackendSupportBeta1.requestedStackSynthesizer(stack)).toBe(explicit);
  });

  test('is bound as before on a stack or Stage pinned to CloudFormation in such an app', () => {
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('app', { stackSynthesizer: new NoTemplateSynthesizer() }) });
    const pinnedStage = new Stage(app, 'Pinned', { synthesisBackendBeta1: CloudFormationSynthesisBackendBeta1.INSTANCE });
    const onStack = new DefaultStackSynthesizer();
    const onStage = new DefaultStackSynthesizer();
    const stack = new Stack(app, 'Stack', { synthesisBackendBeta1: CloudFormationSynthesisBackendBeta1.INSTANCE, synthesizer: onStack });
    const inStage = new Stack(pinnedStage, 'Stack', { synthesizer: onStage });

    expect(Object.getPrototypeOf(stack.synthesizer)).toBe(onStack);
    expect(Object.getPrototypeOf(inStage.synthesizer)).toBe(onStage);
    expect(SynthesisBackendSupportBeta1.requestedStackSynthesizer(stack)).toBeUndefined();
    expect(SynthesisBackendSupportBeta1.requestedStackSynthesizer(inStage)).toBeUndefined();
  });

  test('a NestedStack under a stack with a requested synthesizer is rebound to the nominated one', () => {
    const nominated = new NoTemplateSynthesizer();
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('app', { stackSynthesizer: nominated }) });
    const explicit = new DefaultStackSynthesizer();
    const parent = new Stack(app, 'Parent', { synthesizer: explicit });
    const nested = new NestedStack(parent, 'Nested');

    expect(SynthesisBackendSupportBeta1.requestedStackSynthesizer(parent)).toBe(explicit);
    expect(Object.getPrototypeOf(nested.synthesizer)).toBe(nominated);
    expect(SynthesisBackendSupportBeta1.requestedStackSynthesizer(nested)).toBeUndefined();
  });
});

describe('an explicit synthesizer prop without a backend', () => {
  test('is bound as before, and nothing is recorded as requested', () => {
    const app = new App();
    const explicit = new DefaultStackSynthesizer();
    const stack = new Stack(app, 'Stack', { synthesizer: explicit });

    expect(Object.getPrototypeOf(stack.synthesizer)).toBe(explicit);
    expect(SynthesisBackendSupportBeta1.requestedStackSynthesizer(stack)).toBeUndefined();
    expect(app.synth().getStackByName('Stack').template).toBeDefined();
  });
});

describe('a non-CloudFormation backend with a CloudFormation synthesizer', () => {
  test('fails at synthesis naming the backend and the stack', () => {
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('test:probe') });
    new Stack(app, 'Stack');

    expect(() => app.synth()).toThrow(/Stack 'Stack' uses the synthesis backend 'test:probe'/);
  });

  test('fails for a NestedStack on a backend that nominates no synthesizer, even when the parent has its own', () => {
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('test:probe') });
    const parent = new Stack(app, 'Parent', { synthesizer: new NoTemplateSynthesizer() });
    new NestedStack(parent, 'Nested');

    expect(() => app.synth()).toThrow(/Stack 'Parent\/Nested' uses the synthesis backend 'test:probe'/);
  });

  test('mixed app: a CloudFormation stack writes its template, a backend stack with its own synthesizer writes none', () => {
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('test:probe', { stackSynthesizer: new NoTemplateSynthesizer() }) });
    const probe = new Stack(app, 'Probe');
    const cfn = new Stack(app, 'Cfn', { synthesisBackendBeta1: CloudFormationSynthesisBackendBeta1.INSTANCE });
    new CfnOutput(cfn, 'Out', { value: Aws.REGION });
    new CfnOutput(probe, 'Out', { value: Aws.REGION });

    const assembly = app.synth();

    expect(assembly.getStackByName('Cfn').template.Outputs).toEqual({ Out: { Value: cfnRegion } });
    expect(assembly.tryGetArtifact('Probe')).toBeUndefined();
  });

  test('the CloudFormation backend, explicit or default, synthesizes exactly the same template', () => {
    const build = (props?: { synthesisBackendBeta1: ISynthesisBackendBeta1 }) => {
      const app = new App();
      const stack = new Stack(app, 'Stack', props);
      new CfnResource(stack, 'Res', { type: 'Test::Res', properties: { A: Fn.join('-', ['x', Aws.REGION]), B: stack.toJsonString({ r: Aws.REGION }) } });
      return app.synth().getStackByName('Stack').template;
    };

    expect(build({ synthesisBackendBeta1: CloudFormationSynthesisBackendBeta1.INSTANCE })).toEqual(build());
  });
});
