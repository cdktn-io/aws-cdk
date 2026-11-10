import type { IConstruct } from 'constructs';
import { App, DefaultStackSynthesizer, DefaultTokenResolver, Stack } from '../lib';
import type { CfnCondition, IFragmentConcatenator, IResolveContext, IReusableStackSynthesizer } from '../lib';
import type { ISynthesisBackendBeta1, ReferenceTargetBeta1, StringifyOptionsBeta1 } from '../lib/synthesis-backend';

/**
 * Shared test support for the synthesis backend tests (not a test file itself).
 *
 * `ProbeBackend` records every hook call and answers with `{ 'Fn::Probe': ... }` carriers (RFC C2)
 * that name the backend, so the backend that served a resolve is visible in the output.
 * Intrinsic and stringify carriers embed their unresolved arguments, the pattern RFC §2.2 asks for,
 * so core resolves those arguments again through the same backend.
 */

/** Where and in which pass a hook was called. */
interface CallSite {
  readonly scopePath: string;
  readonly preparing: boolean;
}

export type ProbeCall =
  | CallSite & { readonly hook: 'reference'; readonly reference: ReferenceTargetBeta1 }
  | CallSite & { readonly hook: 'intrinsic'; readonly name: string; readonly args: any }
  | CallSite & { readonly hook: 'condition'; readonly condition: CfnCondition }
  | CallSite & { readonly hook: 'pseudo'; readonly name: string }
  | CallSite & { readonly hook: 'capability'; readonly capability: string }
  | CallSite & { readonly hook: 'stringify'; readonly obj: any; readonly options?: StringifyOptionsBeta1 };

type CallOf<H extends ProbeCall['hook']> = Extract<ProbeCall, { hook: H }>;

/**
 * A concatenator in the shape RFC C5 asks for: string fragments and carriers merge into one
 * `{ 'Fn::Probe': ['concat', parts] }` carrier, adjacent literals are merged, nothing is stringified.
 */
export class ProbeConcat implements IFragmentConcatenator {
  public join(left: any, right: any): any {
    const parts = new Array<any>();
    for (const part of [...partsOf(left), ...partsOf(right)]) {
      if (typeof part === 'string' && typeof parts[parts.length - 1] === 'string') {
        parts[parts.length - 1] += part;
      } else {
        parts.push(part);
      }
    }
    return { 'Fn::Probe': ['concat', parts] };
  }
}

function partsOf(x: any): any[] {
  if (x === undefined) { return []; }
  const probe = x?.['Fn::Probe'];
  return Array.isArray(probe) && probe[0] === 'concat' ? probe[1] : [x];
}

/** A stack synthesizer for a non-CloudFormation backend: it writes nothing. */
export class NoTemplateSynthesizer extends DefaultStackSynthesizer {
  public synthesize() {
  }
}

export interface ProbeBackendOptions {
  /** @default - none, so the stack gets the normal (CloudFormation) synthesizer */
  readonly stackSynthesizer?: IReusableStackSynthesizer;
}

export class ProbeBackend implements ISynthesisBackendBeta1 {
  public readonly tokenResolver = new DefaultTokenResolver(new ProbeConcat());
  public readonly stackSynthesizer?: IReusableStackSynthesizer;
  public readonly calls = new Array<ProbeCall>();

  constructor(public readonly backendId: string = 'test:probe', options: ProbeBackendOptions = {}) {
    this.stackSynthesizer = options.stackSynthesizer;
  }

  /** The recorded calls of one hook, in call order. */
  public callsOf<H extends ProbeCall['hook']>(hook: H): Array<CallOf<H>> {
    return this.calls.filter((c): c is CallOf<H> => c.hook === hook);
  }

  public resolveReference(reference: ReferenceTargetBeta1, context: IResolveContext): any {
    this.calls.push({ hook: 'reference', reference, ...site(context) });
    return { 'Fn::Probe': `${this.backendId}:ref:${reference.attribute}` };
  }

  public resolveIntrinsic(name: string, args: any, context: IResolveContext): any {
    this.calls.push({ hook: 'intrinsic', name, args, ...site(context) });
    return { 'Fn::Probe': [`${this.backendId}:${name}`, args] };
  }

  public resolveCondition(condition: CfnCondition, context: IResolveContext): any {
    this.calls.push({ hook: 'condition', condition, ...site(context) });
    return { 'Fn::Probe': [`${this.backendId}:condition`, condition.logicalId] };
  }

  public resolvePseudo(name: string, context: IResolveContext): any {
    this.calls.push({ hook: 'pseudo', name, ...site(context) });
    return { 'Fn::Probe': `${this.backendId}:${name}` };
  }

  public requireCapability(capability: string, context: IResolveContext): void {
    this.calls.push({ hook: 'capability', capability, ...site(context) });
  }

  public stringify(obj: any, context: IResolveContext, options?: StringifyOptionsBeta1): any {
    this.calls.push({ hook: 'stringify', obj, options, ...site(context) });
    return { 'Fn::Probe': [`${this.backendId}:stringify`, obj] };
  }
}

function site(context: IResolveContext): CallSite {
  return { scopePath: (context.scope as IConstruct).node.path, preparing: context.preparing };
}

/** An App with one stack 'Stack' on a fresh probe backend. */
export function probeStack(backend: ProbeBackend = new ProbeBackend()) {
  const app = new App();
  const stack = new Stack(app, 'Stack', { synthesisBackendBeta1: backend });
  return { app, stack, backend };
}
