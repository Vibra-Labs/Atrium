import { PageHeading } from "../../page-heading";
import { LabelsSection } from "../../system/labels-section";

export default function LabelsPage(): React.ReactElement {
  return (
    <div>
      <PageHeading
        title="Labels"
        intro="Create labels to organize projects, tasks, files and contacts."
      />
      <LabelsSection />
    </div>
  );
}
