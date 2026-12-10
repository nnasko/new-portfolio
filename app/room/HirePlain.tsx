import { DotHeading, TEXT_LINK } from '../components/SitePage';

interface PlainProps {
  /**
   * False while this copy is only there for screen readers, underneath the 3D scene. Its links
   * are then taken out of the Tab order, so the focus never lands on something nobody can see.
   */
  tabbable: boolean;
}

const STUDIO = 'https://kyurkchiev.group';

// What the studio site offers that this page does not.
const ON_THE_STUDIO_SITE = ['an instant estimate', 'the service packages', 'a project planner'];

/** The words of /hire as an ordinary page. */
export default function HirePlain({ tabbable }: PlainProps): React.ReactElement {
  const tabIndex = tabbable ? undefined : -1;
  return (
    <>
      <DotHeading level={1}>hire me</DotHeading>
      <div className="mt-10 max-w-xl space-y-5 text-lg leading-relaxed">
        <p>
          this is my personal site. client work goes through kyurkchiev group, my web studio in norwich. the studio
          builds websites, online shops and automation for businesses. 15 clients so far.
        </p>
        <p>quotes and prices live on the studio site, where you can get:</p>
        <ul className="list-disc space-y-1 pl-5 marker:text-[#22A862]">
          {ON_THE_STUDIO_SITE.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <p>
          <a
            href={STUDIO}
            target="_blank"
            rel="noopener noreferrer"
            tabIndex={tabIndex}
            className={`${TEXT_LINK} font-[family-name:var(--font-fraunces)] text-2xl font-semibold`}
          >
            visit kyurkchiev.group
          </a>
        </p>
      </div>

      <section className="mt-20">
        <DotHeading level={2}>or just say hello</DotHeading>
        <div className="mt-6 max-w-xl space-y-5 text-lg leading-relaxed">
          <p>
            if you want to work on something together, or just talk tech, email me.
          </p>
          <p>
            <a href="mailto:me@atanaskyurkchiev.info" tabIndex={tabIndex} className={`${TEXT_LINK} break-all`}>
              me@atanaskyurkchiev.info
            </a>
          </p>
        </div>
      </section>
    </>
  );
}
