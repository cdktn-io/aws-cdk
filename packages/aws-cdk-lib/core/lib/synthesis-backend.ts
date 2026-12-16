import type { IConstruct } from 'constructs';
import type { CfnCondition } from './cfn-condition';
import type { CfnElement } from './cfn-element';
import { stackOf } from './private/core-construct-finders';
import { STACK_REQUESTED_SYNTHESIZER } from './private/synthesis-backend';
import { Reference } from './reference';
import type { IResolveContext, ITokenResolver } from './resolvable';
import type { Stack } from './stack';
import type { IReusableStackSynthesizer, IStackSynthesizer } from './stack-synthesizers/types';
import { Token } from './token';
import type { ResolutionTypeHint } from './type-hints';
import type * as cloud_assembly_schema from '../../cloud-assembly-schema';

/**
 * Non-default reference rendering requested by the template author.
 *
 * Only cloudformation-include produces these. Public mirror of the private
 * ReferenceRendering enum.
 */
export enum ReferenceRenderingBeta1 {
  /**
   * "${LogicalId}" / "${LogicalId.Attr}" for use inside an Fn::Sub body.
   */
  FN_SUB = 'FN_SUB',

  /**
   * Fn::GetAtt with the "LogicalId.Attr" string argument form.
   */
  GET_ATT_STRING = 'GET_ATT_STRING',
}

/**
 * The address of a same-stack reference, passed to a backend at resolve time.
 */
export interface ReferenceTargetBeta1 {
  /**
   * The referenced CfnElement; for a scoped pseudo reference (ScopedAws), the anchoring scope.
   */
  readonly target: IConstruct;

  /**
   * 'Ref', a Fn::GetAtt attribute name, or, when `pseudo`, the pseudo parameter name ('AWS::Region').
   */
  readonly attribute: string;

  /**
   * CfnResource.cfnResourceType of `target` when it is a CfnResource.
   *
   * @default - not a resource
   */
  readonly cfnResourceType?: string;

  /**
   * Non-default rendering requested by the template author.
   *
   * @default - default rendering: { Ref } or the Fn::GetAtt array form
   */
  readonly rendering?: ReferenceRenderingBeta1;

  /**
   * The type the reference resolves to.
   *
   * @default ResolutionTypeHint.STRING
   */
  readonly typeHint?: ResolutionTypeHint;

  /**
   * True for references created by CfnReference.forPseudo.
   *
   * @default false
   */
  readonly pseudo?: boolean;
}

/**
 * Options for ISynthesisBackendBeta1.stringify.
 */
export interface StringifyOptionsBeta1 {
  /**
   * Indentation, as in Stack.toJsonString(obj, space).
   *
   * @default 0
   */
  readonly space?: number;
}

/**
 * Renders references, intrinsic functions, conditions, pseudo parameters, string concatenation and
 * document stringification in a target document language.
 *
 * The stack synthesizer decides where and how a stack is emitted; the backend decides what language
 * its values are written in.
 *
 * Implementations must follow the contract C1-C9 of the RFC. New hooks are never added to this
 * interface; they ship as ISynthesisBackendBeta2.
 *
 * @subclassable
 */
export interface ISynthesisBackendBeta1 {
  /**
   * Stable identifier used in diagnostics, e.g. 'aws-cdk:cloudformation'.
   */
  readonly backendId: string;

  /**
   * Resolver used by Stack.resolve. Its IFragmentConcatenator decides how string fragments combine.
   */
  readonly tokenResolver: ITokenResolver;

  /**
   * Stack synthesizer for every stack on this backend.
   * Takes precedence over AppProps.defaultStackSynthesizer and over a Stack's explicit `synthesizer`,
   * which it reads with `SynthesisBackendSupportBeta1.requestedStackSynthesizer` and honours or refuses.
   *
   * @default - normal selection
   */
  readonly stackSynthesizer?: IReusableStackSynthesizer;

  /**
   * A reference to a CfnElement attribute or a scoped pseudo parameter (CfnReference, incl. ScopedAws).
   *
   * In the final resolve (`context.preparing` false) the target is always in the resolving stack:
   * a cross-stack reference resolves to the replacement token that the prepare phase assigned
   * instead (`Fn::ImportValue` or `Fn::GetStackOutput` through `resolveIntrinsic`, or a reference to
   * a nested-stack parameter or output in the resolving stack).
   *
   * During the prepare phase (`context.preparing` true), before replacement tokens exist, a
   * cross-stack reference does reach this method with a target in another stack; core uses that
   * result only to find tokens and then discards it. A backend must tolerate such a call (return a
   * carrier) or reject it (throw, since v1 supports no cross-stack references). Either way it must
   * stay pure: no side effects, nothing recorded or cached (contract C1).
   */
  resolveReference(reference: ReferenceTargetBeta1, context: IResolveContext): any;

  /**
   * Every intrinsic function, by CloudFormation name, with UNRESOLVED arguments in the normative
   * shapes of the RFC (the caller resolves the return value again in the same context).
   */
  resolveIntrinsic(name: string, args: any, context: IResolveContext): any;

  /**
   * A reference to a CfnCondition (Fn::If first argument, nested condition functions, direct use).
   */
  resolveCondition(condition: CfnCondition, context: IResolveContext): any;

  /**
   * Aws.* pseudo parameters: 'AWS::AccountId' | 'AWS::URLSuffix' | 'AWS::NotificationARNs' |
   * 'AWS::Partition' | 'AWS::Region' | 'AWS::StackId' | 'AWS::StackName' | 'AWS::NoValue'.
   */
  resolvePseudo(name: string, context: IResolveContext): any;

  /**
   * Called before resolving a construct that needs an engine capability. Today only
   * 'AWS::LanguageExtensions' (FindInMap with default, ToJsonString, Length). Throw if unsupported.
   */
  requireCapability(capability: string, context: IResolveContext): void;

  /**
   * Stack.toJsonString: a value that evaluates, at deploy time, to the JSON text of `obj`.
   */
  stringify(obj: any, context: IResolveContext, options?: StringifyOptionsBeta1): any;
}

/**
 * Today's behavior, as moved code. Exported so mixed apps can pin a stack to CloudFormation.
 */
export class CloudFormationSynthesisBackendBeta1 implements ISynthesisBackendBeta1 {
  /**
   * The shared instance of the CloudFormation backend.
   */
  public static readonly INSTANCE: ISynthesisBackendBeta1 = new CloudFormationSynthesisBackendBeta1();

  public readonly backendId = 'aws-cdk:cloudformation';
  private constructor() {
  }

  public get tokenResolver(): ITokenResolver {
    return cloudFormationLang().CLOUDFORMATION_TOKEN_RESOLVER;
  }

  public resolveReference(reference: ReferenceTargetBeta1, _context: IResolveContext): any {
    if (reference.pseudo) {
      return { Ref: reference.attribute };
    }
    const logicalId = (reference.target as CfnElement).logicalId;
    const attribute = reference.attribute;
    if (reference.rendering === ReferenceRenderingBeta1.FN_SUB) {
      return '${' + logicalId + (attribute === 'Ref' ? '' : `.${attribute}`) + '}';
    }
    if (attribute === 'Ref') {
      return { Ref: logicalId };
    }
    return {
      'Fn::GetAtt': reference.rendering === ReferenceRenderingBeta1.GET_ATT_STRING
        ? `${logicalId}.${attribute}`
        : [logicalId, attribute],
    };
  }

  public resolveIntrinsic(name: string, args: any, context: IResolveContext): any {
    if (name === 'Fn::Join') {
      return resolveFnJoin(args[0], args[1], context);
    }
    return { [name]: args };
  }

  public resolveCondition(condition: CfnCondition, _context: IResolveContext): any {
    return { Condition: condition.logicalId };
  }

  public resolvePseudo(name: string, _context: IResolveContext): any {
    return { Ref: name };
  }

  public requireCapability(capability: string, context: IResolveContext): void {
    stackOf(context.scope).addTransform(capability);
  }

  public stringify(obj: any, context: IResolveContext, options?: StringifyOptionsBeta1): any {
    return cloudFormationLang().tokenAwareStringify(obj, options?.space ?? 0, context);
  }
}

/**
 * The CloudFormation language helpers, loaded on first use.
 *
 * They pull in Stack and App, which read `Aws.*` while they load. Importing them when this module
 * loads would break any load order that starts at `cfn-pseudo`, which reaches this module first.
 */
function cloudFormationLang() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports,@typescript-eslint/consistent-type-imports
  const lang: typeof import('./private/cloudformation-lang') = require('./private/cloudformation-lang');
  return lang;
}

/**
 * Fn::Join of CloudFormation: a list token is passed through, nested joins with the same delimiter
 * are flattened, adjacent literals are pre-concatenated and a single remaining element collapses.
 */
function resolveFnJoin(delimiter: string, listOfValues: any, context: IResolveContext): any {
  if (Token.isUnresolved(listOfValues)) {
    // This is a list token, don't try to do smart things with it.
    return { 'Fn::Join': [delimiter, listOfValues] };
  }
  const resolvedValues = (listOfValues as any[]).map(x => Reference.isReference(x) ? x : context.resolve(x));
  const resolved = cloudFormationLang().minimalCloudFormationJoin(delimiter, resolvedValues);
  if (resolved.length === 1) {
    return resolved[0];
  }
  return { 'Fn::Join': [delimiter, resolved] };
}

/**
 * Supported read access for synthesis backends and their stack synthesizers.
 *
 * Static only, so that no member is added to the heavily subclassed CfnElement and Stack.
 */
export class SynthesisBackendSupportBeta1 {
  /**
   * The unresolved template fragment this element contributes.
   *
   * This is the rendered L1 view after validation and property overrides, for example
   * `{ Resources: {...} }` or `{ Outputs: {...} }`; `{}` when the element does not synthesize.
   * Resolve it with `Stack.resolve()`.
   */
  public static templateFragment(element: CfnElement): any {
    return element._toCloudFormation();
  }

  /**
   * Context lookups reported by this stack (a deep copy: changing it does not change the stack's
   * own list or the cloud assembly manifest).
   *
   * Complete only at `synthesize(session)` time, after construction and Aspects.
   */
  public static missingContext(stack: Stack): cloud_assembly_schema.MissingContext[] {
    // Entries are plain JSON (they are written to manifest.json as is), so a JSON copy is exact.
    return JSON.parse(JSON.stringify((stack as any)._missingContext));
  }

  /**
   * The `synthesizer` this stack passed, when its backend nominates a stack synthesizer and binds that one instead.
   *
   * Read it in the nominated synthesizer's `reusableBind` to honour its settings or refuse it.
   * Undefined when the stack passed none, and for an inner stack a library renders itself (a NestedStack,
   * a servicecatalog ProductStack), whose own synthesizer is bound.
   */
  public static requestedStackSynthesizer(stack: Stack): IStackSynthesizer | undefined {
    return (stack as any)[STACK_REQUESTED_SYNTHESIZER];
  }

  private constructor() {
  }
}
