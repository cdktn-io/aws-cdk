import type { IConstruct } from 'constructs';
import { STACK_TYPE, STAGE_TYPE } from './core-construct-finders';
import type { ISynthesisBackendBeta1 } from '../synthesis-backend';
import { CloudFormationSynthesisBackendBeta1 } from '../synthesis-backend';

/**
 * The default backend, today's CloudFormation behavior.
 */
export const CLOUDFORMATION_BACKEND: ISynthesisBackendBeta1 = CloudFormationSynthesisBackendBeta1.INSTANCE;

/**
 * Where a Stack stores its explicitly selected backend (undefined in CloudFormation apps).
 */
export const STACK_BACKEND = Symbol.for('@aws-cdk/core.Stack.synthesisBackend');

/**
 * The explicitly selected backend of the nearest Stack enclosing the given scope, if any.
 *
 * Walks up from the scope and stops at the first Stack (whose own selection, possibly undefined,
 * is the answer) or at a Stage, so that a nested Stage does not inherit from a Stack above it.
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
    current = current.node.scope;
  }
  return undefined;
}

/**
 * The backend that applies to resolving in the given scope.
 *
 * Never throws: `Tokenization.resolve` accepts any construct as scope, including Stages and
 * the root, where there is no Stack and the CloudFormation backend applies.
 */
export function backendOf(scope: IConstruct): ISynthesisBackendBeta1 {
  let current: IConstruct | undefined = scope;
  while (current) {
    if (STACK_TYPE.isMarked(current)) {
      return (current as any)[STACK_BACKEND] ?? CLOUDFORMATION_BACKEND;
    }
    if (STAGE_TYPE.isMarked(current)) {
      return CLOUDFORMATION_BACKEND;
    }
    current = current.node.scope;
  }
  return CLOUDFORMATION_BACKEND;
}
