import type { Stack } from '../../core';
import { Fn } from '../../core';
import { SynthesisBackendSupportBeta1 } from '../../core/lib/synthesis-backend';
import { ProbeBackend, probeStack } from '../../core/test/synthesis-backend-probe';
import { CfnQueue, CfnQueuePolicy } from '../lib';

// RFC C2: generated L1 validators run on the resolved properties. They accept a backend answer only
// when it looks like an intrinsic (one key starting with 'Fn::'), for number and list properties alike.
function render(stack: Stack) {
  const queue = new CfnQueue(stack, 'Queue', { delaySeconds: Fn.len(Fn.getAzs()) });
  const policy = new CfnQueuePolicy(stack, 'Policy', { queues: Fn.getAzs(), policyDocument: {} });
  return {
    delaySeconds: () => stack.resolve(SynthesisBackendSupportBeta1.templateFragment(queue)).Resources.Queue.Properties.DelaySeconds,
    queues: () => stack.resolve(SynthesisBackendSupportBeta1.templateFragment(policy)).Resources.Policy.Properties.Queues,
  };
}

describe('backend answers in generated L1 properties', () => {
  test('a Fn:: carrier passes the number and list validators', () => {
    const { delaySeconds, queues } = render(probeStack().stack);

    expect(delaySeconds()).toEqual({ 'Fn::Probe': ['test:probe:Fn::Length', { 'Fn::Probe': ['test:probe:Fn::GetAZs', ''] }] });
    expect(queues()).toEqual({ 'Fn::Probe': ['test:probe:Fn::GetAZs', ''] });
  });

  test('fails for an answer that is not a carrier', () => {
    class PlainObjectBackend extends ProbeBackend {
      public resolveIntrinsic(name: string) {
        return { probe: name };
      }
    }
    const { delaySeconds, queues } = render(probeStack(new PlainObjectBackend()).stack);

    expect(delaySeconds).toThrow(/delaySeconds: \{"probe":"Fn::Length"\} should be a number/);
    expect(queues).toThrow(/queues: \{"probe":"Fn::GetAZs"\} should be a list/);
  });
});
