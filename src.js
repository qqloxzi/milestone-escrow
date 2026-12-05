import { BrowserProvider, Contract, ZeroAddress, formatEther, getAddress, isHexString, parseEther, parseUnits } from 'ethers';
import { abi } from './abi.js';
import './style.css';

const $ = (id) => document.getElementById(id);
const wallet = window.ethereum;
const states = ['Teslim bekliyor', 'İncelemede', 'İtiraz edildi', 'Ödeme açıldı', 'Çözüldü', 'İade edildi'];
let session;
let selected;
let balance = 0n;
let busy = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function notice(message, error = false) {
  $('notice').textContent = message;
  $('notice').dataset.error = error;
}

function errorMessage(error) {
  const rpcError = error.error ?? error.info?.error;
  const detail = rpcError?.data?.originalError ?? rpcError?.data ?? rpcError;
  const code = detail?.code ?? rpcError?.code ?? error.code;
  const reason = error.reason || detail?.message || rpcError?.message || error.shortMessage || error.message;
  if (error.code === 'ACTION_REJECTED' || code === 4001) return 'Cüzdan isteği iptal edildi.';
  if (error.code === 'INSUFFICIENT_FUNDS' || /insufficient funds/i.test(reason)) {
    return session?.chain === 31337n
      ? 'Cüzdan bakiyesi işlem tutarını ve ağ ücretini karşılamıyor. Anvil’de bakiyesi olan bir test hesabı kullan.'
      : 'Cüzdan bakiyesi işlem tutarını ve ağ ücretini karşılamıyor. Seçili ağdaki bakiyeni kontrol et.';
  }
  if (code === 4900 || code === 4901) return 'Cüzdanın ağ bağlantısı kesildi. Cüzdanda doğru ağı seçip yeniden bağlan.';
  if (reason === 'could not coalesce error') {
    return `Cüzdan veya RPC isteği başarısız oldu${code ? ` (${code})` : ''}. Cüzdanın ağ ayarlarını kontrol et.`;
  }
  return reason;
}

function updateControls() {
  $('create-fields').disabled = busy || !session?.contract;
  $('lookup-fields').disabled = busy || !session?.contract;
  $('wallet').disabled = busy;
  $('connect-contract').querySelector('button').disabled = busy;
  $('withdraw').disabled = busy || !session?.contract || balance === 0n;
  $('deal').inert = busy;
}

async function run(work) {
  if (busy) return;
  busy = true;
  updateControls();
  notice('');
  try {
    await work();
  } catch (error) {
    notice(errorMessage(error), true);
  } finally {
    busy = false;
    updateControls();
  }
}

function storageKey(chainId) {
  return `milestone-contract-${chainId}`;
}

function resetContract() {
  selected = undefined;
  balance = 0n;
  $('deal').replaceChildren();
  $('balance').textContent = '—';
  $('deal-count').textContent = 'Sözleşmeye bağlanarak anlaşmaları görüntüle.';
}

async function connectWallet(request) {
  if (!wallet) throw new Error('MetaMask gibi bir tarayıcı cüzdanı gerekli.');
  const accounts = await wallet.request({ method: request ? 'eth_requestAccounts' : 'eth_accounts' });
  if (!accounts.length) return;
  const provider = new BrowserProvider(wallet, undefined, { cacheTimeout: -1 });
  const [signer, network] = await Promise.all([provider.getSigner(accounts[0]), provider.getNetwork()]);
  const account = await signer.getAddress();
  session = { provider, signer, account, chain: network.chainId };
  $('wallet').textContent = `${account.slice(0, 6)}…${account.slice(-4)}`;
  $('wallet').title = account;
  $('network').textContent = `Ağ kimliği ${network.chainId}`;
  await refreshWalletFunds();
  const saved = localStorage.getItem(storageKey(network.chainId));
  if (saved) {
    $('address').value = saved;
    await connectContract(saved);
  }
}

async function connectContract(value) {
  if (!session) await connectWallet(true);
  if (!session) throw new Error('Önce cüzdanı bağla.');
  const address = getAddress(value.trim());
  if (await session.provider.getCode(address) === '0x') throw new Error('Bu ağda adrese dağıtılmış bir sözleşme bulunamadı.');
  const contract = new Contract(address, abi, session.signer);
  const [max, deposit, timeout] = await Promise.all([
    contract.MAX_MILESTONES(), contract.DISPUTE_DEPOSIT_BPS(), contract.ARBITER_TIMEOUT(),
  ]);
  resetContract();
  Object.assign(session, { contract, max, deposit, timeout });
  $('address').value = address;
  localStorage.setItem(storageKey(session.chain), address);
  renumber();
  await refreshSummary();
  notice('Sözleşme bağlandı.');
}

const coins = (amount) => `${formatEther(amount)} yerel coin`;
const date = (seconds) => new Date(Number(seconds) * 1000).toLocaleString('tr-TR');

async function refreshWalletFunds() {
  const { provider, account } = session;
  const funds = await provider.getBalance(account);
  $('wallet-funds').textContent = `Cüzdan bakiyesi · ${coins(funds)}`;
}

async function refreshSummary() {
  const { contract, account } = session;
  const [count, available] = await Promise.all([contract.dealCount(), contract.balances(account)]);
  balance = available;
  $('balance').textContent = coins(balance);
  $('deal-count').textContent = count === 0n ? 'Henüz anlaşma yok.' : `${count} anlaşma · Son anlaşma #${count - 1n}`;
}

function amountValue(input) {
  return parseEther(input.value.trim().replace(',', '.'));
}

function renumber() {
  const rows = [...$('rows').children];
  for (const [index, row] of rows.entries()) {
    row.querySelector('strong').textContent = `Aşama ${index + 1}`;
    row.querySelector('.remove').disabled = rows.length === 1;
  }
  $('add').disabled = BigInt(rows.length) >= (session?.max ?? 20n);
  $('total').textContent = coins(rows.reduce((sum, row) => {
    try {
      const amount = amountValue(row.querySelector('.amount'));
      return amount > 0n ? sum + amount : sum;
    } catch {
      return sum;
    }
  }, 0n));
}

function addRow() {
  const row = $('row-template').content.firstElementChild.cloneNode(true);
  row.querySelector('.remove').onclick = () => { row.remove(); renumber(); };
  row.querySelector('.amount').addEventListener('input', renumber);
  $('rows').append(row);
  renumber();
}

async function transact(method, args = [], value) {
  const contract = session.contract;
  notice('İşlemi cüzdanında onayla.');
  const transaction = await contract[method](...args, ...(value === undefined ? [] : [{ value }]));
  notice(`İşlem gönderildi · ${transaction.hash}`);
  const receipt = await transaction.wait();
  notice(`İşlem onaylandı · ${receipt.hash}`);
  return receipt;
}

async function updateAfterWrite() {
  try {
    await Promise.all([refreshSummary(), refreshWalletFunds()]);
    if (selected !== undefined) await loadDeal(selected);
  } catch {
    notice('İşlem onaylandı. Güncel verileri okumak için anlaşmayı yeniden görüntüle.', true);
  }
}

function action(box, label, method, args, value) {
  const button = element('button', label, 'outline');
  button.type = 'button';
  button.onclick = () => run(async () => {
    await transact(method, args, value);
    await updateAfterWrite();
  });
  box.append(button);
}

function actionForm(box, label, buttonText, placeholder, submit) {
  const form = element('form');
  const field = element('label', label);
  const input = element('input');
  input.required = true;
  input.placeholder = placeholder;
  input.autocomplete = 'off';
  field.append(input);
  form.append(field, element('button', buttonText, 'wide'));
  form.onsubmit = (event) => {
    event.preventDefault();
    run(async () => {
      await submit(input.value.trim());
      await updateAfterWrite();
    });
  };
  box.append(form);
}

function milestoneCard(m, index, all, id, deal, now) {
  const state = Number(m.state);
  const { account, timeout, deposit } = session;
  const card = element('article', undefined, 'milestone');
  const title = element('div', undefined, 'section-head');
  const badge = element('span', states[state], 'badge');
  badge.dataset.state = state;
  title.append(element('h3', `Aşama ${index + 1} · ${coins(m.amount)}`), badge);
  card.append(title, element('p', `Son teslim · ${date(m.deadline)}`));
  const reviewEnd = m.submittedAt + deal.reviewPeriod;
  const arbiterEnd = m.disputedAt + timeout;
  if (state !== 0 && state !== 5) card.append(element('p', `Teslim hash’i · ${m.deliveryHash}`));
  if (state === 1) card.append(element('p', `İnceleme sonu · ${date(reviewEnd)}`));
  if (state === 2) card.append(element('p', `Hakem süresi · ${date(arbiterEnd)} · Depozito ${coins(m.deposit)}`));
  const box = element('div', undefined, 'actions');
  const args = [id, index];
  const previous = all[index - 1]?.state;

  if (state === 0 && account === deal.freelancer) {
    if (index === 0 || previous === 3n || previous === 4n) {
      actionForm(box, 'Teslim hash’i (bytes32)', 'Teslim et', '0x…', (hash) => {
        if (!isHexString(hash, 32)) throw new Error('0x ile başlayan 32 baytlık bir hash gir.');
        return transact('submit', [...args, hash]);
      });
    } else {
      card.append(element('p', 'Teslim için önceki aşamanın ödenmiş veya çözümlenmiş olması gerekir.'));
    }
  }
  if (state === 0 && account === deal.client && now > m.deadline) {
    action(box, 'Tutarı geri al', 'reclaimAfterDeadline', args);
  }
  if (state === 1 && account === deal.client) {
    action(box, 'Onayla', 'approve', args);
    if (now <= reviewEnd) {
      const value = m.amount * deposit / 10000n;
      action(box, `İtiraz et · ${coins(value)} depozito`, 'dispute', args, value);
    }
  }
  if (state === 1 && now > reviewEnd) action(box, 'Ödemeyi serbest bırak', 'claimAfterTimeout', args);
  if (state === 2 && account === deal.arbiter) {
    actionForm(box, 'Freelancer payı (%)', 'İtirazı çöz', 'Örn. 50', (percent) => {
      const share = parseUnits(percent.replace(',', '.'), 2);
      if (share < 0n || share > 10000n) throw new Error('Pay 0 ile 100 arasında olmalı.');
      return transact('resolve', [...args, share]);
    });
  }
  if (state === 2 && now > arbiterEnd) action(box, 'Ödemeyi %50 / %50 böl', 'resolveAfterArbiterTimeout', args);
  if (box.childElementCount) card.append(box);
  return card;
}

async function loadDeal(id) {
  const { contract, provider } = session;
  const count = await contract.dealCount();
  if (id < 0n || id >= count) throw new Error('Bu numarada bir anlaşma bulunamadı.');
  const [deal, milestones, block] = await Promise.all([
    contract.deals(id), contract.getMilestones(id), provider.getBlock('latest'),
  ]);
  const facts = element('dl', undefined, 'facts');
  for (const [key, value] of [['Müşteri', deal.client], ['Freelancer', deal.freelancer], ['Hakem', deal.arbiter]]) {
    const row = element('div');
    row.append(element('dt', key), element('dd', value));
    facts.append(row);
  }
  const heading = element('div', undefined, 'section-head');
  const refresh = element('button', 'Yenile', 'outline small');
  refresh.type = 'button';
  refresh.onclick = () => run(() => Promise.all([loadDeal(id), refreshSummary()]));
  heading.append(element('h3', `Anlaşma #${id}`), refresh);
  $('deal').replaceChildren(heading, facts, ...milestones.map((m, index) =>
    milestoneCard(m, index, milestones, id, deal, BigInt(block.timestamp))));
  selected = id;
  $('deal-id').value = id.toString();
}

$('create').onsubmit = (event) => {
  event.preventDefault();
  run(async () => {
    const fields = event.currentTarget.elements;
    const freelancer = getAddress(fields.freelancer.value.trim());
    const arbiter = getAddress(fields.arbiter.value.trim());
    if (new Set([freelancer, arbiter, session.account, ZeroAddress]).size !== 4) {
      throw new Error('Müşteri, freelancer ve hakem için farklı ve geçerli adresler gir.');
    }
    const hours = BigInt(fields.hours.value);
    const block = await session.provider.getBlock('latest');
    const amounts = [];
    const deadlines = [];
    for (const row of $('rows').children) {
      const amount = amountValue(row.querySelector('.amount'));
      const deadline = new Date(row.querySelector('.deadline').value).getTime() / 1000;
      if (amount <= 0n || !Number.isInteger(deadline) || deadline <= block.timestamp) {
        throw new Error('Her aşama için pozitif tutar ve gelecekte bir teslim tarihi gir.');
      }
      amounts.push(amount);
      deadlines.push(BigInt(deadline));
    }
    const total = amounts.reduce((sum, amount) => sum + amount, 0n);
    const receipt = await transact('createDeal', [freelancer, arbiter, hours * 3600n, amounts, deadlines], total);
    for (const log of receipt.logs) {
      if (log.address !== session.contract.target) continue;
      const parsed = session.contract.interface.parseLog(log);
      if (parsed?.name === 'DealCreated') selected = parsed.args.id;
    }
    await updateAfterWrite();
  });
};

$('lookup').onsubmit = (event) => {
  event.preventDefault();
  run(() => loadDeal(BigInt($('deal-id').value)));
};
$('connect-contract').onsubmit = (event) => {
  event.preventDefault();
  run(() => connectContract($('address').value));
};
$('wallet').onclick = () => run(() => connectWallet(true));
$('withdraw').onclick = () => run(async () => {
  await transact('withdraw');
  await updateAfterWrite();
});
$('add').onclick = addRow;
wallet?.on?.('accountsChanged', () => location.reload());
wallet?.on?.('chainChanged', () => location.reload());
addRow();
if (wallet) run(() => connectWallet(false));
