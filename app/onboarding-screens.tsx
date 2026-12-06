import { UI_ASSETS } from './ui/assets';
import { Image, Page, Inline, Italic, Paragraph, Section, Box, PageTitle, LineBreak, Figure, FigCaption, Header, Heading, Subheading, Card, Strong, Bold, Small } from './ui/elements';
import EmptyState from './ui/empty-state';
import { go } from './navigation';
import { TRAINER_NAME, type Student } from './reppy-data';
import Icon from './ui/icon';
import { ActionButton, Button } from './ui/controls';

function Brand() {
  return (
    <Button className="brand-mark brand-button" type="button" onClick={() => go('/')} aria-label="REPPY — на стартовый экран">
      <Image className="brand-logo" src={UI_ASSETS.wordmark} alt="" />
    </Button>
  );
}

export function LoadingScreen({ message, progress = false }: { message: string; progress?: boolean }) {
  return (
    <Page className="loading-screen" aria-busy="true">
      <Image className="loading-logo" src={UI_ASSETS.logo} alt="REPPY" />
      {progress && <Inline className="loading-bar" aria-hidden="true"><Italic /></Inline>}
      <Paragraph>{message}</Paragraph>
    </Page>
  );
}

export function WelcomeScreen({ onLogin, accountMode = false }: { onLogin: () => void; accountMode?: boolean }) {
  return (
    <Page className="welcome-page">
      <Header className="welcome-header">
        <Brand />
        <Button type="button" onClick={() => document.getElementById('pricing-title')?.focus()}>Тарифы</Button>
      </Header>
      <Section className="welcome-screen">
        <Box className="welcome-copy">
          <Paragraph className="eyebrow">Для персональных тренеров</Paragraph>
          <PageTitle>Веди учеников.<LineBreak /><Inline>Видь прогресс.</Inline></PageTitle>
          <Paragraph className="welcome-description">Составляй программы, назначай занятия и следи за абонементами. Ученик отмечает подходы, а ты видишь, как меняются его результаты.</Paragraph>
          <Button className="primary-button" type="button" onClick={onLogin}>
            {accountMode ? 'Войти в REPPY' : 'Попробовать REPPY'} <Icon name="arrow-right" />
          </Button>
          <Paragraph className="welcome-note">{accountMode ? 'Первый ученик бесплатно' : 'Демо без регистрации'}</Paragraph>
        </Box>
        <Image className="hero-mascot" src={UI_ASSETS.mascot} alt="Динозавр REPPY со спортивной сумкой" />
      </Section>

      <Section className="landing-section" aria-labelledby="product-title">
        <Paragraph className="eyebrow">Внутри REPPY</Paragraph>
        <Heading id="product-title">От плана до результата</Heading>
        <Box className="product-gallery">
          {[
            { title: 'Планируй неделю', text: 'Открой расписание, выбери ученика и назначь занятие. Возьми готовую программу или повтори прошлую тренировку с новой нагрузкой.', image: UI_ASSETS.schedule, alt: 'Расписание занятий тренера' },
            { title: 'Веди тренировку', text: 'Ученик видит твои подсказки, записывает вес и повторы прямо в зале. После занятия он может рассказать, как себя чувствует.', image: UI_ASSETS.workout, alt: 'Подходы, вес и повторы на экране ученика' },
            { title: 'Сравнивай результаты', text: 'Выбери упражнение и сравни лучшие подходы по датам. Открой нужную тренировку, чтобы разобрать с учеником каждый подход.', image: UI_ASSETS.progress, alt: 'График прогресса по упражнению' },
          ].map(({ title, text, image, alt }) => (
            <Figure key={image}>
              <FigCaption><Subheading>{title}</Subheading><Paragraph>{text}</Paragraph></FigCaption>
              <Image src={image} alt={alt} loading="lazy" width={390} height={844} />
            </Figure>
          ))}
        </Box>
      </Section>

      <Section className="pricing-section" aria-labelledby="pricing-title">
        <Header className="pricing-heading">
          <Heading id="pricing-title" tabIndex={-1}>Тарифы для тренера</Heading>
          <Paragraph>Цена зависит от числа активных учеников. Ученик считается активным, если ему назначена хотя бы одна тренировка в текущем месяце.</Paragraph>
        </Header>
        <Box className="student-free-note"><Icon name="users" /><Inline><Strong>Для ученика — 0 ₽</Strong>Всегда и независимо от тарифа тренера.</Inline></Box>
        <Box className="price-tier-grid">
          <Card><Inline>СТАРТ</Inline><Strong>0 ₽<Small>/ месяц</Small></Strong><Paragraph><Bold>1</Bold> активный ученик</Paragraph></Card>
          <Card className="featured"><Inline>ПРАКТИКА</Inline><Strong>499 ₽<Small>/ месяц</Small></Strong><Paragraph><Bold>2–5</Bold> активных учеников</Paragraph><Italic>Для частного тренера</Italic></Card>
          <Card><Inline>КОМАНДА</Inline><Strong>990 ₽<Small>/ месяц</Small></Strong><Paragraph><Bold>6–15</Bold> активных учеников</Paragraph></Card>
          <Card><Inline>СТУДИЯ</Inline><Strong>1 490 ₽<Small>/ месяц</Small></Strong><Paragraph><Bold>16+</Bold> активных учеников</Paragraph></Card>
        </Box>
        <Paragraph className="pricing-footnote">Внутри диапазона цена фиксирована. При изменении команды тариф автоматически обновится со следующего месяца.</Paragraph>
      </Section>

      <Section className="landing-cta">
        <Box>
          <Heading>{accountMode ? 'Начни с одного ученика' : 'Попробуй обе роли'}</Heading>
          <Paragraph>{accountMode ? 'Войди в REPPY, пригласи ученика по ссылке и назначь первую тренировку.' : 'В демо уже есть ученики и программы. Назначь занятие как тренер, затем переключись на ученика и отметь первый подход.'}</Paragraph>
        </Box>
        <Button className="primary-button" type="button" onClick={onLogin}><Icon name="arrow-right" /> {accountMode ? 'Войти в аккаунт' : 'Открыть демо'}</Button>
      </Section>
    </Page>
  );
}

export function DemoInvitationScreen({ student, onAccept }: { student?: Student; onAccept: (student: Student) => void }) {
  if (!student) {
    return <Page className="invitation-screen"><Brand /><EmptyState icon="close" title="Ссылка не работает" text="Попроси тренера создать новое приглашение." action="На главную" onAction={() => go('/')} /></Page>;
  }
  const initials = student.name.trim().split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase();
  return (
    <Page className="invitation-screen">
      <Brand />
      <Section className="invitation-card">
        <Inline className="invite-avatar">{initials}</Inline>
        <Paragraph className="eyebrow">Приглашение в REPPY</Paragraph>
        <PageTitle>{TRAINER_NAME.toUpperCase()} ЗОВЁТ ТЕБЯ В КОМАНДУ</PageTitle>
        <Paragraph>Привет, {student.name}! Здесь ты будешь получать тренировки и отмечать результаты прямо в зале.</Paragraph>
        <ActionButton icon="check" onClick={() => onAccept(student)}>Принять приглашение</ActionButton>
      </Section>
    </Page>
  );
}
