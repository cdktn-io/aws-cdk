import type { IConstruct } from 'constructs';
import { STACK_TYPE, STAGE_TYPE } from './core-construct-finders';
import type { ISynthesisBackendBeta1 } from '../synthesis-backend';
import { CloudFormationSynthesisBackendBeta1 } from '../synthesis-backend';

/**
 * The default backend, today's CloudFormation behavior.
 *
 * Read on each call and never when this module loads: the public module may still be loading then
 * (it reaches this one through an import cycle), which would leave the default undefined.
 */
export function cloudFormationBackend(): ISynthesisBackendBeta1 {
  return CloudFormationSynthesisBackendBeta1.INSTANCE;
}

/**
 * Where a Stack stores its explicitly selected backend (undefined in CloudFormation apps).
 */
export const STACK_BACKEND = Symbol.for('@aws-cdk/core.Stack.synthesisBackend');

/**
 * Where a Stack stores the `synthesizer` it passed when its backend nominates one, which is bound instead.
 */
export const STACK_REQUESTED_SYNTHESIZER = Symbol.for('@aws-cdk/core.Stack.requestedSynthesizer');

const INNER_STACK_SYNTHESIZER = Symbol.for('@aws-cdk/core.innerStackSynthesizer');

/**
 * Marks the synthesizer a library passes for an inner stack it renders itself (NestedStack, ProductStack):
 * a Stack binds it as is, and never hands it to the synthesizer its backend nominates.
 */
export function innerStackSynthesizer<T extends object>(synthesizer: T): T {
  Object.defineProperty(synthesizer, INNER_STACK_SYNTHESIZER, { value: true });
  return synthesizer;
}

/**
 * Whether the synthesizer was marked with `innerStackSynthesizer`.
 */
export function isInnerStackSynthesizer(synthesizer: object): boolean {
  return INNER_STACK_SYNTHESIZER in synthesizer;
}

/**
 * The explicitly selected backend of the nearest Stack enclosing the given scope, if any.
 *
 * Walks up from the scope and stops at the first Stack (whose own selection, possibly undefined,
 * is the answer) or at a Stage, so that a nested Stage does not inherit from a Stack above it.
 * Anything without a `node` (resolve scopes are not type-checked at runtime) ends the walk.
 */
export function enclosingStackBackend(scope: IConstruct): ISynthesisBackendBeta1 | undefined {
  let current: IConstruct | undefined = scope;
  while (current) {
    if (STACK_TYPE.isMarked(current)) {
      return (current as any)[STACK_BACKEND];
    }
    if (STAGE_TYPE.isMarked(current)) {
      return undefined;
    }
    current = current.node?.scope;
  }
  return undefined;
}

/**
 * The backend that applies to resolving in the given scope.
 *
 * Never throws: `Tokenization.resolve` accepts any scope, including Stages, the root and objects
 * that are not constructs at all, where there is no Stack and the CloudFormation backend applies.
 */
export function backendOf(scope: IConstruct): ISynthesisBackendBeta1 {
  return enclosingStackBackend(scope) ?? cloudFormationBackend();
}
