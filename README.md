# Milestone Escrow

`MilestoneEscrow.sol` için Türkçe web arayüzü. İşlemler tarayıcı cüzdanı üzerinden imzalanır. Cüzdan ve sözleşme aynı EVM ağında olmalıdır.

## Çalıştırma

```sh
npm ci
npm run dev
```

Terminalin gösterdiği adresi aç. Cüzdanını bağla ve dağıtılmış sözleşme adresini gir. İlk anlaşmanın numarası 0’dır. İlgili cüzdan hesabına geçince aşamanın durumuna göre teslim, onay, itiraz veya hakem işlemleri görünür. Zincirdeki süreleri ve bakiyeyi yeniden okumak için anlaşma kartındaki **Yenile** düğmesini kullan.

Teslim alanı 32 baytlık bir hash kabul eder. İtiraz depozitosunu arayüz sözleşmenin belirlediği oranla hesaplar. Süre dolduğunda ödeme veya iade için ilgili düğmeden bir zincir işlemi gönderilir. Açılan tutarlar **Çekilebilir bakiye** bölümünden alınır.

## Yerel test

Foundry kullanıyorsan bir terminalde `anvil` çalıştır. Başka bir terminalde, bu proje klasöründeyken aşağıdaki komutlarla sözleşmeyi yerel zincire dağıt.

```sh
test_root=$(mktemp -d)
cp MilestoneEscrow.sol "$test_root/"
forge create --root "$test_root" MilestoneEscrow.sol:MilestoneEscrow \
  --rpc-url http://127.0.0.1:8545 --broadcast --unlocked \
  --from 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
```

Cüzdanda RPC adresi `http://127.0.0.1:8545`, zincir kimliği `31337` olan yerel ağı seç. Yerel deneme için Anvil'in terminalde gösterdiği test hesaplarını kullan. Önceki komutun **Deployed to** satırındaki adresi arayüze gir.
