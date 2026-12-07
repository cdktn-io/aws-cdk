import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { App, Aws, CfnResource, NestedStack, Stack } from '../lib';
import type { FileAssetSource } from '../lib';
import { NoTemplateSynthesizer, ProbeBackend, probeStack } from './synthesis-backend-probe';
import { CloudFormationSynthesisBackendBeta1, SynthesisBackendSupportBeta1 } from '../lib/synthesis-backend';

/**
 * How core treats a backend's answers: the RFC §6 contract items that core, not the backend, owns.
 */

describe('C1: hooks also run in the prepare pass, whose output is discarded', () => {
  test('a pseudo parameter is asked for while preparing and again in the final resolve; only the final answer reaches the fragment', () => {
    const backend = new ProbeBackend('test:probe', { stackSynthesizer: new NoTemplateSynthesizer() });
    const app = new App();
    const stack = new Stack(app, 'Stack', { synthesisBackendBeta1: backend });
    const res = new CfnResource(stack, 'Res', { type: 'Test::Res', properties: { Name: `x-${Aws.REGION}` } });

    app.synth();
    const preparing = backend.callsOf('pseudo').map(c => c.preparing);
    const fragment = stack.resolve(SynthesisBackendSupportBeta1.templateFragment(res));

    // The prepare pass (findTokens) joins fragments with a plain StringConcat, which would render a
    // carrier as "[object Object]"; that result never reaches the output.
    expect(preparing).toContain(true);
    expect(fragment.Resources.Res.Properties.Name).toEqual({ 'Fn::Probe': ['concat', ['x-', { 'Fn::Probe': 'test:probe:AWS::Region' }]] });
  });
});

describe('C3: core neither mutates nor shares the objects a backend returns', () => {
  test('returned carriers are frozen, yet resolve succeeds and every resolve gets its own copy', () => {
    const returned = new Array<any>();
    class FreezingBackend extends ProbeBackend {
      public resolvePseudo(name: string, context: any) {
        const answer = Object.freeze(super.resolvePseudo(name, context));
        returned.push(answer);
        return answer;
      }
    }
    const { stack } = probeStack(new FreezingBackend());

    const first = stack.resolve({ a: Aws.REGION });
    const second = stack.resolve({ a: Aws.REGION });

    expect(first).toEqual({ a: { 'Fn::Probe': 'test:probe:AWS::Region' } });
    expect(first.a).not.toBe(second.a);
    expect(returned).not.toContain(first.a);
  });
});

describe('C6: addPropertyOverride merges into the resolved carrier', () => {
  // Pins today's behaviour: deepMerge treats only real CloudFormation intrinsic keys as atomic, so
  // an object override lands next to the carrier key (the backend must detect the sibling keys),
  // while an override that is itself an intrinsic, or a scalar, replaces the carrier.
  function setup() {
    const { stack } = probeStack();
    const res = new CfnResource(stack, 'Res', { type: 'Test::Res', properties: { Value: Aws.REGION } });
    const value = () => stack.resolve(SynthesisBackendSupportBeta1.templateFragment(res)).Resources.Res.Properties.Value;
    return { res, value };
  }

  test('a nested override path becomes a sibling key of the carrier', () => {
    const { res, value } = setup();
    res.addPropertyOverride('Value.Extra', 'x');

    expect(value()).toEqual({ 'Fn::Probe': 'test:probe:AWS::Region', 'Extra': 'x' });
  });

  test('a plain object override is merged into the carrier, not substituted for it', () => {
    const { res, value } = setup();
    res.addPropertyOverride('Value', { Other: 1 });

    expect(value()).toEqual({ 'Fn::Probe': 'test:probe:AWS::Region', 'Other': 1 });
  });

  test('an override that is itself a CloudFormation intrinsic replaces the carrier', () => {
    const { res, value } = setup();
    res.addPropertyOverride('Value', { Ref: 'Other' });

    expect(value()).toEqual({ Ref: 'Other' });
  });

  test('a scalar override replaces the carrier', () => {
    const { res, value } = setup();
    res.addPropertyOverride('Value', 'literal');

    expect(value()).toEqual('literal');
  });
});

describe('C7: a cross-stack reference into a backend stack', () => {
  test('reaches the backend with a foreign target while preparing, then as Fn::ImportValue; the producer gets the export', () => {
    const app = new App();
    const producer = new Stack(app, 'Producer');
    const backend = new ProbeBackend('test:probe', { stackSynthesizer: new NoTemplateSynthesizer() });
    const consumer = new Stack(app, 'Consumer', { synthesisBackendBeta1: backend });
    const resource = new CfnResource(producer, 'Res', { type: 'Test::Res' });
    new CfnResource(consumer, 'User', { type: 'Test::User', properties: { Value: resource.ref } });

    const assembly = app.synth();

    // Prepare pass: no replacement token yet, so the reference reaches resolveReference with a
    // target in another stack (the ISynthesisBackendBeta1.resolveReference docs say so).
    const prepareCalls = backend.callsOf('reference');
    expect(prepareCalls.length).toBeGreaterThan(0);
    expect(prepareCalls.every(c => c.preparing && c.reference.target === resource && c.scopePath.startsWith('Consumer'))).toBe(true);

    // Final resolve: the replacement token, an ImportValue through the consumer backend.
    backend.calls.length = 0;
    const exportName = expect.stringMatching(/^Producer:ExportsOutputRefRes[0-9A-F]{8}$/);
    expect(consumer.resolve(resource.ref)).toEqual({ 'Fn::Probe': ['test:probe:Fn::ImportValue', exportName] });
    expect(backend.calls).toEqual([
      { hook: 'intrinsic', name: 'Fn::ImportValue', args: exportName, scopePath: 'Consumer', preparing: false },
    ]);
    expect(Object.values(assembly.getStackByName('Producer').template.Outputs)).toEqual([
      { Value: { Ref: 'Res' }, Export: { Name: exportName } },
    ]);
  });
});

describe('a NestedStack on a backend that nominates a stack synthesizer', () => {
  /** Records what the nominated synthesizer sees; reusableBind copies share `log` through the prototype. */
  class RecordingSynthesizer extends NoTemplateSynthesizer {
    public readonly log = new Array<string>();
    public bind(stack: Stack) {
      super.bind(stack);
      this.log.push(`bind ${stack.node.path} nested=${stack.nested} parent=${stack.nestedStackParent?.node.path}`);
    }
    public addFileAsset(asset: FileAssetSource) {
      this.log.push(`addFileAsset ${this.boundStack.node.path} ${asset.fileName}`);
      return super.addFileAsset(asset);
    }
    public synthesize() {
      this.log.push(`synthesize ${this.boundStack.node.path}`);
    }
  }

  function setup() {
    const synthesizer = new RecordingSynthesizer();
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('test:probe', { stackSynthesizer: synthesizer }) });
    const parent = new Stack(app, 'Parent');
    const nested = new NestedStack(parent, 'Nested');
    const deeper = new NestedStack(nested, 'Deeper');
    new CfnResource(deeper, 'Res', { type: 'Test::Res' });
    return { app, parent, nested, synthesizer };
  }

  test('binds each nested stack once it is nested, uploads no template and synthesizes children before parents', () => {
    const { app, synthesizer } = setup();

    const assembly = app.synth();

    expect(synthesizer.log).toEqual([
      'bind Parent nested=false parent=undefined',
      'bind Parent/Nested nested=true parent=Parent',
      'bind Parent/Nested/Deeper nested=true parent=Parent/Nested',
      'synthesize Parent/Nested/Deeper',
      'synthesize Parent/Nested',
      'synthesize Parent',
    ]);
    expect(fs.readdirSync(assembly.directory).filter(f => f.endsWith('.template.json'))).toEqual([]);
  });

  test('the nested-stack resource keeps its parameters but carries no TemplateURL', () => {
    const { app, parent, nested } = setup();
    nested.setParameter('Param', 'value');
    app.synth();

    const fragment = parent.resolve(SynthesisBackendSupportBeta1.templateFragment(nested.nestedStackResource!));

    expect(Object.values<any>(fragment.Resources).map(r => [r.Type, r.Properties])).toEqual([
      ['AWS::CloudFormation::Stack', { Parameters: { Param: 'value' } }],
    ]);
  });
});

describe('module loading', () => {
  // The backend modules sit in an import cycle with Stack, App and the `Aws` pseudo parameters. A load
  // order that reads a value of the cycle before its module finished would leave that value undefined.
  const lib = path.join(__dirname, '..', 'lib');
  const entries = [
    'index', 'synthesis-backend', 'private/synthesis-backend', 'private/pseudo-intrinsic', 'private/cfn-reference',
    'private/cloudformation-lang', 'cfn-fn', 'cfn-pseudo', 'cfn-condition', 'stack', 'nested-stack',
  ];

  // The build rewrites every `require` in the emitted JavaScript to load on first use, which hides
  // load-order defects. 'source' therefore makes `.ts` win over a built `.js` next to it.
  const cases = entries.flatMap(entry => [[entry, 'source'], [entry, 'built']]);

  test.each(cases)('loading %s first in a fresh process (%s) gives the one CloudFormation backend', (entry, mode) => {
    const script = [
      'require("ts-node/register/transpile-only");',
      ...(mode === 'source' ? [
        'const handlers = { ...require.extensions };',
        'Object.keys(handlers).forEach((ext) => delete require.extensions[ext]);',
        'Object.assign(require.extensions, { ".ts": handlers[".ts"] }, handlers);',
      ] : []),
      `require(${JSON.stringify(path.join(lib, entry))});`,
      `const priv = require(${JSON.stringify(path.join(lib, 'private/synthesis-backend'))});`,
      `const pub = require(${JSON.stringify(path.join(lib, 'synthesis-backend'))});`,
      'const instance = pub.CloudFormationSynthesisBackendBeta1.INSTANCE;',
      `const loaded = path.extname(require.resolve(${JSON.stringify(path.join(lib, entry))}));`,
      'process.stdout.write(JSON.stringify({',
      '  one: instance !== undefined && priv.cloudFormationBackend() === instance,',
      '  tokenResolver: instance.tokenResolver !== undefined,',
      '  partition: typeof require(' + JSON.stringify(path.join(lib, 'cfn-pseudo')) + ').Aws.PARTITION,',
      '  loaded,',
      '}));',
    ].join('\n');

    const result = JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }));

    expect(result).toEqual({
      one: true,
      tokenResolver: true,
      partition: 'string',
      loaded: mode === 'source' ? '.ts' : expect.stringMatching(/^\.(js|ts)$/),
    });
  });

  test('the exported instance is the CloudFormation backend', () => {
    expect(CloudFormationSynthesisBackendBeta1.INSTANCE.backendId).toEqual('aws-cdk:cloudformation');
  });
});
