import Image from "next/image";
import Link from "next/link";
import { Aperture, ArrowRight, ChevronDown, Download, LockKeyhole, Send, Smartphone } from "lucide-react";
import { demoCover, demoGalleryPath, demoStudio, demoTitle } from "@/lib/demo-gallery";
import styles from "./home.module.css";

const features = [
  { icon: Aperture, title: "Brand it as yours", detail: "Set your studio name and colours. Give clients a dedicated, ad-free space for their event." },
  { icon: LockKeyhole, title: "Choose who can open it", detail: "Share with anyone who has the link, or require a gallery password. Clients don’t need an account." },
  { icon: Smartphone, title: "Easy to browse on a phone", detail: "Clients can browse thumbnails and open photos full screen on mobile or desktop." },
  { icon: Download, title: "Deliver the original files", detail: "Clients can download the original photographs you uploaded, one at a time." },
  { icon: Send, title: "Send it the way clients expect", detail: "Share on WhatsApp, copy the gallery link into a message or send a QR code. Share the password separately." },
];

const steps = [
  { title: "Make it yours", detail: "Sign in with your pilot account. Set up studio branding and create a draft event." },
  { title: "Prepare the gallery", detail: "Choose link or password access, set an expiry if needed and upload your photos. Check that they’re ready before publishing." },
  { title: "Send it to your client", detail: "Publish, then copy the link, open WhatsApp or download the QR code. Clients can view and save the photos you share." },
];

const questions = [
  { question: "Do clients need an account?", answer: "No. They open the gallery link or scan the QR code. If you’ve enabled password protection, they also need the password you share with them." },
  { question: "Can clients download the original photos?", answer: "Yes. Clients with access can download individual originals. Gallery does not offer a bulk ZIP download." },
  { question: "What are the pilot limits?", answer: "The defaults are three retained events per photographer, with up to 10 GB of originals and 3,000 registered photos per event. Supported originals are JPEG, PNG and WebP, up to 50 MiB per file. Your dashboard shows your allowance and usage." },
  { question: "What happens when a gallery expires?", answer: "Expiry and unpublishing stop new gallery access, but keep the event and photos stored. They do not free an event slot. Previously issued photo URLs can work until they expire, and downloaded copies can’t be recalled." },
  { question: "Can I permanently delete a gallery?", answer: "You can request deletion from the event dashboard. The gallery closes immediately. Its slot is released only after verified cleanup. Some older galleries may remain deletion pending if earlier storage writes can’t be safely cleared." },
  { question: "How do I join the pilot?", answer: "Public signup is closed for the supervised pilot. A Gallery administrator sets up each participating photographer’s account. Already admitted? Sign in using the credentials shared with you." },
];

export default function Home() {
  return (
    <div className={styles.home}>
      <a href="#main-content" className={styles.skip}>Skip to content</a>
      <header className={styles.header}>
        <div className={`${styles.shell} ${styles.headerInner}`}>
          <Link href="/" className={styles.wordmark}><Aperture size={23} aria-hidden="true" />Gallery</Link>
          <nav className={styles.navigation} aria-label="Main navigation">
            <Link href={demoGalleryPath}>Demo gallery</Link>
            <a href="#how-it-works">How it works</a>
            <a href="#faq">FAQ</a>
          </nav>
          <Link href="/dashboard" prefetch={false} className={styles.login}>Photographer login <ArrowRight size={15} aria-hidden="true" /></Link>
        </div>
      </header>

      <main id="main-content" tabIndex={-1}>
        <section className={`${styles.shell} ${styles.hero}`} aria-labelledby="hero-title">
          <div className={styles.heroCopy}>
            <p className={styles.eyebrow}>For wedding &amp; event photographers in India</p>
            <h1 id="hero-title">Your photos.<br /><em>Your studio’s gallery.</em></h1>
            <p className={styles.intro}>Deliver events in a branded client gallery. Let clients browse on their phones and download original photos, without ads or an account.</p>
            <div className={styles.heroActions}>
              <Link href={demoGalleryPath} className={styles.primary}>Open demo gallery <ArrowRight size={17} aria-hidden="true" /></Link>
              <a href="#pilot" className={styles.textAction}>Explore pilot access</a>
            </div>
          </div>

          <figure className={styles.preview} aria-label="Client gallery product preview">
            <Link href={demoGalleryPath} className={styles.previewFrame} aria-label="Open the sample client gallery">
              <div className={styles.previewHeader}>
                <span className={styles.previewMark} aria-hidden="true">K</span>
                <span className={styles.previewStudio}><small>{demoStudio}</small><strong>{demoTitle}</strong></span>
                <span className={styles.previewArrow}><ArrowRight size={18} aria-hidden="true" /></span>
              </div>
              <Image src={demoCover} alt="A couple beneath a floral arch in an Indian wedding courtyard" width={1536} height={1024}
                sizes="(max-width: 870px) calc(100vw - 40px), (max-width: 1240px) 48vw, 560px" className={styles.cover} preload />
            </Link>
            <figcaption>Sample client gallery using synthetic photographs</figcaption>
          </figure>
        </section>

        <section className={styles.featureSection} aria-labelledby="features-title">
          <div className={styles.shell}>
            <h2 id="features-title" className={styles.sectionTitle}>A better way to deliver the day.</h2>
            <ul className={styles.features}>
              {features.map(({ icon: Icon, title, detail }) => (
                <li key={title}>
                  <Icon size={23} aria-hidden="true" />
                  <h3>{title}</h3>
                  <p>{detail}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="how-it-works" className={`${styles.shell} ${styles.section}`} aria-labelledby="steps-title">
          <h2 id="steps-title" className={styles.sectionTitle}>How Gallery works</h2>
          <ol className={styles.steps}>
            {steps.map(({ title, detail }) => <li key={title}><h3>{title}</h3><p>{detail}</p></li>)}
          </ol>
        </section>

        <section id="pilot" className={`${styles.shell} ${styles.pilot}`} aria-labelledby="pilot-title">
          <div>
            <h2 id="pilot-title" className={styles.sectionTitle}>A supervised photographer pilot.</h2>
            <p>Gallery is preparing for a supervised pilot with wedding photographers, event photographers and small studios. An administrator sets up participating accounts.</p>
          </div>
          <div className={styles.pilotActions}>
            <Link href="/signup" className={styles.primary}>Photographer account access <ArrowRight size={17} aria-hidden="true" /></Link>
            <Link href="/dashboard" prefetch={false} className={styles.textAction}>Already admitted? Log in</Link>
          </div>
        </section>

        <section id="faq" className={`${styles.shell} ${styles.section} ${styles.faq}`} aria-labelledby="faq-title">
          <h2 id="faq-title" className={styles.sectionTitle}>Frequently asked questions</h2>
          <div className={styles.questions}>
            {questions.map(({ question, answer }) => (
              <details key={question}>
                <summary>{question}<ChevronDown size={18} aria-hidden="true" /></summary>
                <p>{answer}</p>
              </details>
            ))}
          </div>
        </section>
      </main>

      <footer className={styles.footer}>
        <div className={`${styles.shell} ${styles.footerInner}`}>
          <Link href="/" className={styles.wordmark}><Aperture size={22} aria-hidden="true" />Gallery</Link>
          <p>Received a client gallery? Open the link your photographer sent you.</p>
          <Link href={demoGalleryPath}>Open demo gallery</Link>
        </div>
      </footer>
    </div>
  );
}
