import { App, Aws, Stack } from '../lib';
import { ProbeBackend, probeStack } from './synthesis-backend-probe';

describe('Stack.toJsonString', () => {
  test('a backend receives the object, the indentation and the resolving scope', () => {
    const { stack, backend } = probeStack();
    const obj = { a: Aws.REGION };

    expect(stack.resolve(stack.toJsonString(obj, 4))).toEqual({
      'Fn::Probe': ['test:probe:stringify', { a: { 'Fn::Probe': 'test:probe:AWS::Region' } }],
    });
    expect(backend.callsOf('stringify')).toEqual([{ hook: 'stringify', obj, options: { space: 4 }, scopePath: 'Stack', preparing: false }]);
  });

  test('called unbound, it resolves through the backend of the stack that consumes the token', () => {
    const backend = new ProbeBackend();
    const app = new App();
    const custom = new Stack(app, 'Custom', { synthesisBackendBeta1: backend });
    const plain = new Stack(app, 'Plain');
    const { toJsonString } = plain;

    const token = toJsonString({ a: 1 });

    expect(plain.resolve(token)).toEqual('{"a":1}');
    expect(custom.resolve(token)).toEqual({ 'Fn::Probe': ['test:probe:stringify', { a: 1 }] });
    expect(backend.callsOf('stringify').map(s => s.scopePath)).toEqual(['Custom']);
  });
});
