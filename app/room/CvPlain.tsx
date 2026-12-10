import { DotHeading, TEXT_LINK } from '../components/SitePage';
import { CONTACT, EDUCATION, EXPERIENCE, EXTRAS, type Entry } from '../cv/content';

interface PlainProps {
  /**
   * False while this copy is only there for screen readers, underneath the 3D scene. Its links
   * are then taken out of the Tab order, so the focus never lands on something nobody can see.
   */
  tabbable: boolean;
}

function EntryList({ entries }: { entries: Entry[] }): React.ReactElement {
  return (
    <div className="mt-6 space-y-8 print:space-y-4">
      {entries.map((entry) => (
        // break-inside keeps one job from being split across two printed pages.
        <article key={`${entry.place}-${entry.dates}`} className="break-inside-avoid">
          {/* Place and role on the left, where and when on the right. On a phone the right side drops underneath. */}
          <div className="sm:flex sm:items-baseline sm:justify-between sm:gap-6">
            <h3 className="font-semibold">{entry.place}</h3>
            <p className="shrink-0 text-sm text-[#14261D]/70 sm:text-base">{entry.location}</p>
          </div>
          <div className="sm:flex sm:items-baseline sm:justify-between sm:gap-6">
            <p className="italic">{entry.role}</p>
            <p className="shrink-0 text-sm text-[#14261D]/70 sm:text-base">{entry.dates}</p>
          </div>
          {entry.points.length > 0 && (
            <ul className="mt-3 list-disc space-y-2 pl-5 leading-relaxed marker:text-[#22A862]">
              {entry.points.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
          )}
        </article>
      ))}
    </div>
  );
}

/** The CV as an ordinary page. */
export default function CvPlain({ tabbable }: PlainProps): React.ReactElement {
  const tabIndex = tabbable ? undefined : -1;
  return (
    <>
      <DotHeading level={1}>atanas kyurkchiev</DotHeading>
      <ul className="mt-8 flex flex-col gap-x-6 gap-y-2 text-sm sm:flex-row sm:flex-wrap md:text-base">
        {CONTACT.map((item) => (
          <li key={item.href}>
            <a
              href={item.href}
              tabIndex={tabIndex}
              // The email opens the mail app, the two profiles open in a new tab.
              {...(item.href.startsWith('http') ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
              className={`${TEXT_LINK} break-all`}
            >
              {item.text}
            </a>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-sm md:text-base print:hidden">
        <a href="/cv.pdf" download="atanas-kyurkchiev-cv.pdf" tabIndex={tabIndex} className={TEXT_LINK}>
          download as a pdf
        </a>
      </p>

      <section className="mt-16 print:mt-8">
        <DotHeading level={2}>education</DotHeading>
        <EntryList entries={EDUCATION} />
      </section>

      <section className="mt-16 print:mt-8">
        <DotHeading level={2}>work experience</DotHeading>
        <EntryList entries={EXPERIENCE} />
      </section>

      <section className="mt-16 print:mt-8">
        <DotHeading level={2}>additional information</DotHeading>
        <dl className="mt-6 space-y-3 leading-relaxed">
          {EXTRAS.map((extra) => (
            <div key={extra.label}>
              <dt className="inline font-semibold">{extra.label}: </dt>
              <dd className="inline">{extra.text}</dd>
            </div>
          ))}
        </dl>
      </section>
    </>
  );
}
