import { App, DefaultTokenResolver, Fn, Stack, StringConcat, Tokenization } from '../lib';
import { STACK_BACKEND } from '../lib/private/synthesis-backend';
import type { ISynthesisBackendBeta1 } from '../lib/synthesis-backend';

/**
 * Records every intrinsic and capability request in order and answers with a carrier that does not
 * embed the arguments, so that the arguments seen here are exactly what core handed over.
 */
class RecordingBackend implements ISynthesisBackendBeta1 {
  public readonly backendId = 'test:recording';
  public readonly tokenResolver = new DefaultTokenResolver(new StringConcat());
  public readonly events = new Array<{ kind: 'intrinsic'; name: string; args: any; scopePath: string } | { kind: 'capability'; capability: string }>();

  public resolveReference() {
    return { 'Fn::Probe': 'reference' };
  }
  public resolveIntrinsic(name: string, args: any, context: any) {
    this.events.push({ kind: 'intrinsic', name, args, scopePath: context.scope.node.path });
    return { 'Fn::Probe': name };
  }
  public resolveCondition() {
    return { 'Fn::Probe': 'condition' };
  }
  public resolvePseudo(name: string) {
    return { 'Fn::Probe': name };
  }
  public requireCapability(capability: string) {
    this.events.push({ kind: 'capability', capability });
  }
  public stringify(obj: any) {
    return { 'Fn::Probe': JSON.stringify(obj) };
  }

  public intrinsics() {
    return this.events.flatMap(e => e.kind === 'intrinsic' ? [e] : []);
  }
}

function backendStack() {
  const app = new App();
  const stack = new Stack(app, 'Stack');
  const backend = new RecordingBackend();
  (stack as any)[STACK_BACKEND] = backend;
  return { stack, backend };
}

// Deploy-time values used as arguments, so that the Fn.* helpers do not short-circuit.
const tokenString = () => Fn.ref('Thing');
const tokenList = () => Fn.getAzs('us-east-1');
const isToken = expect.stringMatching(/\$\{Token\[|^#\{Token\[/);

interface Case {
  readonly name: string;
  readonly build: () => any;
  readonly expectedName: string;
  readonly expectedArgs: any;
}

describe('every Fn.* member reaches resolveIntrinsic in its normative argument shape', () => {
  const cases: Case[] = [
    { name: 'ref', build: () => Fn.ref('Logical'), expectedName: 'Ref', expectedArgs: 'Logical' },
    { name: 'getAtt', build: () => Fn.getAtt('Logical', 'Arn'), expectedName: 'Fn::GetAtt', expectedArgs: ['Logical', 'Arn'] },
    { name: 'findInMap', build: () => Fn.findInMap('Map', 'top', 'second'), expectedName: 'Fn::FindInMap', expectedArgs: ['Map', 'top', 'second', undefined] },
    { name: 'findInMap with default', build: () => Fn.findInMap('Map', 'top', 'second', 'dflt'), expectedName: 'Fn::FindInMap', expectedArgs: ['Map', 'top', 'second', { DefaultValue: 'dflt' }] },
    { name: 'transform', build: () => Fn.transform('Macro', { a: 1 }), expectedName: 'Fn::Transform', expectedArgs: { Name: 'Macro', Parameters: { a: 1 } } },
    { name: 'getAzs', build: () => Fn.getAzs('us-east-1'), expectedName: 'Fn::GetAZs', expectedArgs: 'us-east-1' },
    { name: 'getAzs of the current region', build: () => Fn.getAzs(), expectedName: 'Fn::GetAZs', expectedArgs: '' },
    { name: 'importValue', build: () => Fn.importValue('Export'), expectedName: 'Fn::ImportValue', expectedArgs: 'Export' },
    {
      name: 'getStackOutput',
      build: () => Fn.getStackOutput('Other', 'Out', 'eu-west-1', 'arn:role'),
      expectedName: 'Fn::GetStackOutput',
      expectedArgs: { StackName: 'Other', Region: 'eu-west-1', RoleArn: 'arn:role', OutputName: 'Out' },
    },
    { name: 'select', build: () => Fn.select(1, tokenList()), expectedName: 'Fn::Select', expectedArgs: [1, expect.anything()] },
    { name: 'split', build: () => Fn.split(',', tokenString()), expectedName: 'Fn::Split', expectedArgs: [',', isToken] },
    { name: 'sub', build: () => Fn.sub('${A}'), expectedName: 'Fn::Sub', expectedArgs: '${A}' },
    { name: 'sub with variables', build: () => Fn.sub('${A}', { A: 'b' }), expectedName: 'Fn::Sub', expectedArgs: ['${A}', { A: 'b' }] },
    { name: 'base64', build: () => Fn.base64('data'), expectedName: 'Fn::Base64', expectedArgs: 'data' },
    { name: 'cidr', build: () => Fn.cidr('10.0.0.0/16', 4, '8'), expectedName: 'Fn::Cidr', expectedArgs: ['10.0.0.0/16', 4, '8'] },
    { name: 'cidr without size mask', build: () => Fn.cidr('10.0.0.0/16', 4), expectedName: 'Fn::Cidr', expectedArgs: ['10.0.0.0/16', 4, undefined] },
    { name: 'conditionAnd', build: () => Fn.conditionAnd(Fn.conditionEquals('a', 'b'), Fn.conditionEquals('c', 'd')), expectedName: 'Fn::And', expectedArgs: expect.any(Array) },
    { name: 'conditionOr', build: () => Fn.conditionOr(Fn.conditionEquals('a', 'b'), Fn.conditionEquals('c', 'd')), expectedName: 'Fn::Or', expectedArgs: expect.any(Array) },
    { name: 'conditionEquals', build: () => Fn.conditionEquals('a', 'b'), expectedName: 'Fn::Equals', expectedArgs: ['a', 'b'] },
    { name: 'conditionNot', build: () => Fn.conditionNot(Fn.conditionEquals('a', 'b')), expectedName: 'Fn::Not', expectedArgs: [expect.anything()] },
    { name: 'conditionIf', build: () => Fn.conditionIf('Cond', 'yes', 'no'), expectedName: 'Fn::If', expectedArgs: ['Cond', 'yes', 'no'] },
    { name: 'conditionContains', build: () => Fn.conditionContains(['a', 'b'], 'a'), expectedName: 'Fn::Contains', expectedArgs: [['a', 'b'], 'a'] },
    { name: 'conditionEachMemberEquals', build: () => Fn.conditionEachMemberEquals(['a', 'b'], 'a'), expectedName: 'Fn::EachMemberEquals', expectedArgs: [['a', 'b'], 'a'] },
    { name: 'conditionEachMemberIn', build: () => Fn.conditionEachMemberIn(['a'], ['a', 'b']), expectedName: 'Fn::EachMemberIn', expectedArgs: [['a'], ['a', 'b']] },
    { name: 'refAll', build: () => Fn.refAll('AWS::EC2::VPC::Id'), expectedName: 'Fn::RefAll', expectedArgs: 'AWS::EC2::VPC::Id' },
    { name: 'valueOf', build: () => Fn.valueOf('Param', 'Attr'), expectedName: 'Fn::ValueOf', expectedArgs: ['Param', 'Attr'] },
    { name: 'valueOfAll', build: () => Fn.valueOfAll('AWS::EC2::VPC::Id', 'Attr'), expectedName: 'Fn::ValueOfAll', expectedArgs: ['AWS::EC2::VPC::Id', 'Attr'] },
    { name: 'join', build: () => Fn.join('-', ['a', tokenString()]), expectedName: 'Fn::Join', expectedArgs: ['-', ['a', isToken]] },
    { name: 'toJsonString', build: () => Fn.toJsonString(tokenList()), expectedName: 'Fn::ToJsonString', expectedArgs: expect.anything() },
    { name: 'len', build: () => Fn.len(tokenList()), expectedName: 'Fn::Length', expectedArgs: expect.anything() },
  ];

  test.each(cases)('$name', ({ build, expectedName, expectedArgs }) => {
    const { stack, backend } = backendStack();
    const value = build();

    const resolved = stack.resolve(value);

    // The backend answer replaces the whole intrinsic; the last request is the one under test
    // (helpers such as getAzs or split nest other tokens inside their arguments).
    const calls = backend.intrinsics();
    const call = calls.find(c => c.name === expectedName);
    expect(call).toBeDefined();
    expect(call!.args).toEqual(expectedArgs);
    expect(call!.scopePath).toBe('Stack');
    expect(JSON.stringify(resolved)).toContain(`"Fn::Probe":"${expectedName}"`);
  });

  test('condition functions nested in other condition functions carry their own unresolved functions', () => {
    const { stack, backend } = backendStack();

    stack.resolve(Fn.conditionNot(Fn.conditionEquals('a', 'b')));

    const [not] = backend.intrinsics();
    expect(not.name).toBe('Fn::Not');
    expect(not.args).toHaveLength(1);
    expect(Tokenization.isResolvable(not.args[0])).toBe(true);
  });
});

describe('capabilities', () => {
  test.each([
    ['Fn.findInMap with a default', () => Fn.findInMap('M', 'a', 'b', 'd'), 'Fn::FindInMap'],
    ['Fn.toJsonString', () => Fn.toJsonString(tokenList()), 'Fn::ToJsonString'],
    ['Fn.len', () => Fn.len(tokenList()), 'Fn::Length'],
  ])('%s asks for AWS::LanguageExtensions once, before the intrinsic', (_name, build, intrinsic) => {
    const { stack, backend } = backendStack();

    stack.resolve(build());

    const relevant = backend.events.filter(e => e.kind === 'capability' || e.name === intrinsic);
    expect(relevant.map(e => e.kind === 'capability' ? e.capability : e.name)).toEqual(['AWS::LanguageExtensions', intrinsic]);
  });

  test('Fn.findInMap without a default needs no capability', () => {
    const { stack, backend } = backendStack();

    stack.resolve(Fn.findInMap('M', 'a', 'b'));

    expect(backend.events.filter(e => e.kind === 'capability')).toEqual([]);
  });
});

describe('the CloudFormation default is unchanged', () => {
  test('addTransform runs once per resolution, in resolution order, around explicit transforms', () => {
    const stack = new Stack();
    stack.addTransform('First');

    const resolved = stack.resolve({ a: Fn.len(tokenList()), b: Fn.toJsonString(tokenList()) });

    expect(stack.templateOptions.transforms).toEqual(['First', 'AWS::LanguageExtensions', 'AWS::LanguageExtensions']);
    expect(resolved).toEqual({
      a: { 'Fn::Length': { 'Fn::GetAZs': 'us-east-1' } },
      b: { 'Fn::ToJsonString': { 'Fn::GetAZs': 'us-east-1' } },
    });
  });

  test('FindInMap renders with and without a default; the default requires the transform', () => {
    const stack = new Stack();

    expect(stack.resolve(Fn.findInMap('M', 'a', 'b'))).toEqual({ 'Fn::FindInMap': ['M', 'a', 'b', undefined] });
    expect(stack.templateOptions.transforms).toBeUndefined();
    expect(stack.resolve(Fn.findInMap('M', 'a', 'b', 'd'))).toEqual({ 'Fn::FindInMap': ['M', 'a', 'b', { DefaultValue: 'd' }] });
    expect(stack.templateOptions.transforms).toEqual(['AWS::LanguageExtensions']);
  });

  test('Fn::Join passes a list token through, flattens, merges literals and collapses a single element', () => {
    const stack = new Stack();
    const list = tokenList();

    expect(stack.resolve(Fn.join(',', list))).toEqual({ 'Fn::Join': [',', { 'Fn::GetAZs': 'us-east-1' }] });
    expect(stack.resolve(Fn.join('-', ['a', 'b', tokenString()]))).toEqual({ 'Fn::Join': ['-', ['a-b', { Ref: 'Thing' }]] });
    expect(stack.resolve(Fn.join('-', ['x', Fn.join('-', [tokenString(), 'y'])]))).toEqual({ 'Fn::Join': ['-', ['x', { Ref: 'Thing' }, 'y']] });
    expect(stack.resolve(Fn.join('-', [tokenString()]))).toEqual({ Ref: 'Thing' });
  });

  test('resolving with an App as scope keeps working for a function that needs no capability', () => {
    const app = new App();

    const resolved = Tokenization.resolve(Fn.sub('${A}', { A: 'b' }), {
      scope: app,
      resolver: new DefaultTokenResolver(new StringConcat()),
    });

    expect(resolved).toEqual({ 'Fn::Sub': ['${A}', { A: 'b' }] });
  });

  test('Fn._isFnBase is true for function tokens and false for anything else', () => {
    expect(Fn._isFnBase(Fn.getAtt('R', 'A'))).toBe(true);
    expect(Fn._isFnBase(Fn._findInMap('M', 'a', 'b'))).toBe(true);
    expect(Fn._isFnBase({ 'Fn::GetAtt': ['R', 'A'] })).toBe(false);
    expect(Fn._isFnBase(null)).toBe(false);
    expect(Fn._isFnBase('str')).toBe(false);
  });
});
