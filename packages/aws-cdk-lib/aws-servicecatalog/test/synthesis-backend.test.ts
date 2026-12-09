import * as fs from 'fs';
import * as path from 'path';
import * as sns from '../../aws-sns';
import { App, Stack, SynthesisBackendSupportBeta1 } from '../../core';
import { NoTemplateSynthesizer, ProbeBackend } from '../../core/test/synthesis-backend-probe';
import * as servicecatalog from '../lib';

describe('a ProductStack in an app with a non-CloudFormation synthesis backend', () => {
  // ProductStack passes its own ProductStackSynthesizer and overrides Stack._synthesizeTemplate, so
  // the S2 guard (a non-CloudFormation backend must not write a CloudFormation template) never runs.
  test('inherits the backend and writes its template file with the backend carriers, without an error', () => {
    const app = new App({ synthesisBackendBeta1: new ProbeBackend('test:probe', { stackSynthesizer: new NoTemplateSynthesizer() }) });
    const parent = new Stack(app, 'Parent');
    const productStack = new servicecatalog.ProductStack(parent, 'Product');
    new sns.Topic(productStack, 'Topic', { topicName: `${productStack.region}-topic` });
    new servicecatalog.CloudFormationProduct(parent, 'CfnProduct', {
      productName: 'p',
      owner: 'o',
      productVersions: [{ productVersionName: 'v1', cloudFormationTemplate: servicecatalog.CloudFormationTemplate.fromProductStack(productStack) }],
    });

    // Its ProductStackSynthesizer is bound as is, not handed to the nominated synthesizer.
    expect(SynthesisBackendSupportBeta1.requestedStackSynthesizer(productStack)).toBeUndefined();

    const assembly = app.synth();
    const template = JSON.parse(fs.readFileSync(path.join(assembly.directory, productStack.templateFile), 'utf8'));

    expect(assembly.artifacts.map(a => a.id)).toEqual(['Tree']);
    expect(Object.values(template.Resources)).toEqual([{
      Type: 'AWS::SNS::Topic',
      Properties: { TopicName: { 'Fn::Probe': ['concat', [{ 'Fn::Probe': 'test:probe:AWS::Region' }, '-topic']] } },
    }]);
  });
});
