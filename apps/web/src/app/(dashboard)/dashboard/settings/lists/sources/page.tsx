import { PageHeading } from "../../page-heading";
import { LeadSourcesSection } from "../../lead-sources/lead-sources-section";

export default function SourcesPage(): React.ReactElement {
  return (
    <div>
      <PageHeading
        title="Lead sources"
        intro="Where your contacts come from. Pick one on each contact to see what brings in business."
      />
      <LeadSourcesSection />
    </div>
  );
}
