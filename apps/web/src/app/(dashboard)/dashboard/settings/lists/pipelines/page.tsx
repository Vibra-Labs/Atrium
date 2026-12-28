import { PageHeading } from "../../page-heading";
import { PipelineStagesSection } from "../../pipeline-stages/pipeline-stages-section";

export default function PipelinesPage(): React.ReactElement {
  return (
    <div>
      <PageHeading
        title="Pipelines"
        intro="The steps your potential contracts move through before they're won or lost. Set up a pipeline for each kind of work; new potential contracts start in the first one. Click a pipeline or a stage to rename, move or delete it."
      />
      <PipelineStagesSection />
    </div>
  );
}
