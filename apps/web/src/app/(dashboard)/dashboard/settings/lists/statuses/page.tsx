import { PageHeading } from "../../page-heading";
import { ProjectStatusesSection } from "../../project-statuses/project-statuses-section";

export default function StatusesPage(): React.ReactElement {
  return (
    <div>
      <PageHeading
        title="Project statuses"
        intro="The chips on every signed project in this workspace. Click one to rename, recolor, move or delete it. Built-in statuses can be renamed but not deleted."
      />
      <ProjectStatusesSection />
    </div>
  );
}
