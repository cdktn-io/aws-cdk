import { Fn, Stack } from '../lib';
import { probeStack } from './synthesis-backend-probe';

// Deploy-time values used as arguments, so that the Fn.* helpers do not short-circuit.
const tokenString = () => Fn.ref('Thing');
const tokenList = () => Fn.getAzs('us-east-1');

interface Case {
  readonly name: string;
  /** Builds the value under test and the args the backend must receive, sharing token instances. */
  readonly build: () => { value: any; expectedName: string; expectedArgs: any };
}

const simple = (name: string, value: () => any, expectedName: string, expectedArgs: any): Case =>
  ({ name, build: () => ({ value: value(), expectedName, expectedArgs }) });

describe('every Fn.* member reaches resolveIntrinsic in its normative argument shape (RFC §2.2)', () => {
  const cases: Case[] = [
    simple('ref', () => Fn.ref('Logical'), 'Ref', 'Logical'),
    simple('getAtt', () => Fn.getAtt('Logical', 'Arn'), 'Fn::GetAtt', ['Logical', 'Arn']),
    simple('findInMap', () => Fn.findInMap('Map', 'top', 'second'), 'Fn::FindInMap', ['Map', 'top', 'second', undefined]),
    simple('findInMap with default', () => Fn.findInMap('Map', 'top', 'second', 'dflt'), 'Fn::FindInMap', ['Map', 'top', 'second', { DefaultValue: 'dflt' }]),
    simple('transform', () => Fn.transform('Macro', { a: 1 }), 'Fn::Transform', { Name: 'Macro', Parameters: { a: 1 } }),
    simple('getAzs', () => Fn.getAzs('us-east-1'), 'Fn::GetAZs', 'us-east-1'),
    simple('getAzs of the current region', () => Fn.getAzs(), 'Fn::GetAZs', ''),
    simple('importValue', () => Fn.importValue('Export'), 'Fn::ImportValue', 'Export'),
    simple('getStackOutput', () => Fn.getStackOutput('Other', 'Out', 'eu-west-1', 'arn:role'), 'Fn::GetStackOutput',
      { StackName: 'Other', Region: 'eu-west-1', RoleArn: 'arn:role', OutputName: 'Out' }),
    {
      name: 'select',
      build: () => { const list = tokenList(); return { value: Fn.select(1, list), expectedName: 'Fn::Select', expectedArgs: [1, list] }; },
    },
    {
      name: 'split',
      build: () => { const source = tokenString(); return { value: Fn.split(',', source), expectedName: 'Fn::Split', expectedArgs: [',', source] }; },
    },
    simple('sub', () => Fn.sub('${A}'), 'Fn::Sub', '${A}'),
    simple('sub with variables', () => Fn.sub('${A}', { A: 'b' }), 'Fn::Sub', ['${A}', { A: 'b' }]),
    simple('base64', () => Fn.base64('data'), 'Fn::Base64', 'data'),
    simple('cidr', () => Fn.cidr('10.0.0.0/16', 4, '8'), 'Fn::Cidr', ['10.0.0.0/16', 4, '8']),
    simple('cidr without size mask', () => Fn.cidr('10.0.0.0/16', 4), 'Fn::Cidr', ['10.0.0.0/16', 4, undefined]),
    {
      name: 'conditionAnd',
      build: () => {
        const [a, b] = [Fn.conditionEquals('a', 'b'), Fn.conditionEquals('c', 'd')];
        return { value: Fn.conditionAnd(a, b), expectedName: 'Fn::And', expectedArgs: [a, b] };
      },
    },
    {
      name: 'conditionOr',
      build: () => {
        const [a, b] = [Fn.conditionEquals('a', 'b'), Fn.conditionEquals('c', 'd')];
        return { value: Fn.conditionOr(a, b), expectedName: 'Fn::Or', expectedArgs: [a, b] };
      },
    },
    simple('conditionEquals', () => Fn.conditionEquals('a', 'b'), 'Fn::Equals', ['a', 'b']),
    {
      name: 'conditionNot',
      build: () => { const a = Fn.conditionEquals('a', 'b'); return { value: Fn.conditionNot(a), expectedName: 'Fn::Not', expectedArgs: [a] }; },
    },
    simple('conditionIf', () => Fn.conditionIf('Cond', 'yes', 'no'), 'Fn::If', ['Cond', 'yes', 'no']),
    simple('conditionContains', () => Fn.conditionContains(['a', 'b'], 'a'), 'Fn::Contains', [['a', 'b'], 'a']),
    simple('conditionEachMemberEquals', () => Fn.conditionEachMemberEquals(['a', 'b'], 'a'), 'Fn::EachMemberEquals', [['a', 'b'], 'a']),
    simple('conditionEachMemberIn', () => Fn.conditionEachMemberIn(['a'], ['a', 'b']), 'Fn::EachMemberIn', [['a'], ['a', 'b']]),
    simple('refAll', () => Fn.refAll('AWS::EC2::VPC::Id'), 'Fn::RefAll', 'AWS::EC2::VPC::Id'),
    simple('valueOf', () => Fn.valueOf('Param', 'Attr'), 'Fn::ValueOf', ['Param', 'Attr']),
    simple('valueOfAll', () => Fn.valueOfAll('AWS::EC2::VPC::Id', 'Attr'), 'Fn::ValueOfAll', ['AWS::EC2::VPC::Id', 'Attr']),
    {
      name: 'join',
      build: () => { const t = tokenString(); return { value: Fn.join('-', ['a', 'b', t]), expectedName: 'Fn::Join', expectedArgs: ['-', ['a', 'b', t]] }; },
    },
    {
      name: 'join of a list token (not flattened)',
      build: () => { const list = tokenList(); return { value: Fn.join(',', list), expectedName: 'Fn::Join', expectedArgs: [',', list] }; },
    },
    {
      name: 'join of a single element (not collapsed)',
      build: () => { const t = tokenString(); return { value: Fn.join('-', [t]), expectedName: 'Fn::Join', expectedArgs: ['-', [t]] }; },
    },
    {
      name: 'toJsonString',
      build: () => { const list = tokenList(); return { value: Fn.toJsonString(list), expectedName: 'Fn::ToJsonString', expectedArgs: list }; },
    },
    {
      name: 'len',
      build: () => { const list = tokenList(); return { value: Fn.len(list), expectedName: 'Fn::Length', expectedArgs: list }; },
    },
  ];

  test.each(cases)('$name', ({ build }) => {
    const { stack, backend } = probeStack();
    const { value, expectedName, expectedArgs } = build();

    const resolved = stack.resolve(value);

    // The outer intrinsic is asked first; the probe's carrier embeds its arguments, so intrinsics
    // nested in them are asked after it, by the re-resolve of that carrier.
    const [call] = backend.callsOf('intrinsic');
    expect(call).toEqual({ hook: 'intrinsic', name: expectedName, args: expectedArgs, scopePath: 'Stack', preparing: false });
    expect(resolved).toEqual({ 'Fn::Probe': [`test:probe:${expectedName}`, stack.resolve(expectedArgs)] });
  });

  test('a join nested in a join with the same delimiter reaches the backend unflattened, outer first', () => {
    const { stack, backend } = probeStack();
    const t = tokenString();
    const inner = Fn.join('-', [t, 'y']);

    stack.resolve(Fn.join('-', ['x', inner]));

    expect(backend.callsOf('intrinsic').filter(c => c.name === 'Fn::Join').map(c => c.args)).toEqual([
      ['-', ['x', inner]],
      ['-', [t, 'y']],
    ]);
  });
});

describe('capabilities', () => {
  test.each([
    ['Fn.findInMap with a default', () => Fn.findInMap('M', 'a', 'b', 'd'), 'Fn::FindInMap'],
    ['Fn.toJsonString', () => Fn.toJsonString(tokenList()), 'Fn::ToJsonString'],
    ['Fn.len', () => Fn.len(tokenList()), 'Fn::Length'],
  ])('%s asks for AWS::LanguageExtensions once, before the intrinsic', (_name, build, intrinsic) => {
    const { stack, backend } = probeStack();

    stack.resolve(build());

    const relevant = backend.calls.filter(c => c.hook === 'capability' || (c.hook === 'intrinsic' && c.name === intrinsic));
    expect(relevant.map(c => c.hook === 'capability' ? c.capability : intrinsic)).toEqual(['AWS::LanguageExtensions', intrinsic]);
  });

  test('Fn.findInMap without a default needs no capability', () => {
    const { stack, backend } = probeStack();

    stack.resolve(Fn.findInMap('M', 'a', 'b'));

    expect(backend.callsOf('capability')).toEqual([]);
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

  test('Fn._isFnBase is true for function tokens and false for anything else', () => {
    expect(Fn._isFnBase(Fn.getAtt('R', 'A'))).toBe(true);
    expect(Fn._isFnBase(Fn._findInMap('M', 'a', 'b'))).toBe(true);
    expect(Fn._isFnBase({ 'Fn::GetAtt': ['R', 'A'] })).toBe(false);
    expect(Fn._isFnBase(null)).toBe(false);
    expect(Fn._isFnBase('str')).toBe(false);
  });
});
