import LandingPage from "../components/landing/LandingPage";

export default function Home() {
  return (
    <>
      {/* Match the hero picture's art direction; never preload both variants. */}
      <link
        rel="preload"
        as="image"
        href="/tad-cabin-mobile-v3.webp"
        media="(max-width: 960px)"
        fetchPriority="high"
      />
      <link
        rel="preload"
        as="image"
        href="/tad-cabin-desktop-v3.webp"
        media="(width > 960px)"
        fetchPriority="high"
      />
      <LandingPage />
    </>
  );
}
