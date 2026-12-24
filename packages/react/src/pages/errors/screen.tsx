import { AdminLayout, Head, PageHeader, type ScreenErrorPageProps } from '@mezielabs/azu-react'
import { screenBreadcrumbs } from '@mezielabs/azu/shared'

/**
 * Shown with a 500 in place of a screen or a resource that can't open:
 * its options, or one of a screen's widgets, can't work as written. The
 * rest of the panel, and the app, carry on.
 */
export default function ScreenError({ azu, screen, problems }: ScreenErrorPageProps) {
  return (
    <AdminLayout azu={azu} title={screen.label}>
      <Head title={screen.label} />
      <PageHeader
        page="errors/screen"
        title={screen.label}
        breadcrumbs={screenBreadcrumbs(screen)}
      />
      <div className="azu-screen" data-azu-screen={screen.name}>
        <div className="azu-form-errors" role="alert">
          <p>This page can&apos;t open until its configuration is fixed:</p>
          <ul>
            {problems.map((problem, index) => (
              <li key={index}>{problem}</li>
            ))}
          </ul>
          <p>
            The server log and <code>node ace azu:doctor</code> report it too.
          </p>
        </div>
      </div>
    </AdminLayout>
  )
}
