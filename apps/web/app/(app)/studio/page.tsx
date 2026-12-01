import { GenscapeStudio } from '@/components/studio/genscape-studio';
import { getGenscapeConfig } from '@/lib/genscape';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'GenScape Agent' };

export default function StudioPage() {
  let url = '';
  try {
    url = getGenscapeConfig().iframeUrl;
  } catch {
    // The Studio shows the deployment error without mounting a frame.
  }
  return <GenscapeStudio key={url} url={url} />;
}
