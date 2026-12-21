import { useState } from 'react';
import { useRoute } from '@/lib/router';
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { CartDrawer } from '@/components/CartDrawer';
import { HomePage } from '@/pages/HomePage';
import { ShopPage } from '@/pages/ShopPage';
import { ArtistsPage } from '@/pages/ArtistsPage';
import { ArtworkDetailPage } from '@/pages/ArtworkDetailPage';
import { ArtistPage } from '@/pages/ArtistPage';
import { CartPage } from '@/pages/CartPage';
import { CheckoutPage } from '@/pages/CheckoutPage';
import { LoginPage } from '@/pages/LoginPage';
import { SignupPage } from '@/pages/SignupPage';
import { ForgotPasswordPage } from '@/pages/ForgotPasswordPage';
import { ResetPasswordPage } from '@/pages/ResetPasswordPage';
import { BuyerDashboardPage } from '@/pages/BuyerDashboardPage';
import { ArtistDashboardPage } from '@/pages/ArtistDashboardPage';
import { ArtistProfileEditPage } from '@/pages/ArtistProfileEditPage';
import { ArtworkUploadPage } from '@/pages/ArtworkUploadPage';
import { PaymentSuccessPage } from '@/pages/PaymentSuccessPage';
import { PaymentCancelledPage } from '@/pages/PaymentCancelledPage';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { Link } from '@/lib/router';

function NotFoundPage() {
  return (
    <div className="container-content flex flex-col items-center justify-center gap-5 py-32 text-center">
      <p className="font-serif text-7xl font-light text-clay-500">404</p>
      <p className="font-serif text-2xl text-ink">Page not found</p>
      <Link to="/" className="btn-outline">
        Back to home
      </Link>
    </div>
  );
}

export default function App() {
  const route = useRoute();
  const [cartOpen, setCartOpen] = useState(false);

  let page: React.ReactNode;
  switch (route.name) {
    case 'home':
      page = <HomePage />;
      break;
    case 'shop':
      page = <ShopPage key={route.category} initialCategory={route.category} />;
      break;
    case 'artists':
      page = <ArtistsPage />;
      break;
    case 'artwork':
      page = <ArtworkDetailPage slug={route.slug} onOpenCart={() => setCartOpen(true)} />;
      break;
    case 'artist':
      page = <ArtistPage slug={route.slug} />;
      break;
    case 'cart':
      page = <CartPage />;
      break;
    case 'checkout':
      page = <CheckoutPage />;
      break;
    case 'login':
      page = <LoginPage next={route.next} />;
      break;
    case 'signup':
      page = <SignupPage next={route.next} />;
      break;
    case 'forgot-password':
      page = <ForgotPasswordPage expired={route.expired} />;
      break;
    case 'reset-password':
      page = <ResetPasswordPage />;
      break;
    case 'email-link':
      page = <div className="container-content py-16"><div className="shimmer h-12 w-64 rounded" /></div>;
      break;
    case 'dashboard':
      page = <BuyerDashboardPage />;
      break;
    case 'artist-dashboard':
      page = <ArtistDashboardPage />;
      break;
    case 'artist-profile-edit':
      page = <ArtistProfileEditPage />;
      break;
    case 'artist-upload':
      page = <ArtworkUploadPage key="new" />;
      break;
    case 'artist-edit-artwork':
      page = <ArtworkUploadPage key={route.slug} editSlug={route.slug} />;
      break;
    case 'payment-success':
      page = <PaymentSuccessPage purchaseId={route.purchaseId} sessionId={route.sessionId} />;
      break;
    case 'payment-cancelled':
      page = <PaymentCancelledPage artworkId={route.artworkId} />;
      break;
    default:
      page = <NotFoundPage />;
  }

  return (
    <div className="flex min-h-screen flex-col">
      <Header onOpenCart={() => setCartOpen(true)} />
      <main className="flex-1">
        <ErrorBoundary key={JSON.stringify(route)}>{page}</ErrorBoundary>
      </main>
      <Footer />
      <CartDrawer open={cartOpen} onClose={() => setCartOpen(false)} />
    </div>
  );
}
